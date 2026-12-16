"""Timeline-read benchmark: what the author-note resolver adds to `timeline_index`.

Not a test (pytest does not collect it). Run by hand:

    uv run --no-sync python -m blaym_notebook.tests.service.bench_timeline

Shape: one branch of about 7,600 events (a generated month at the size Probe C measured), about
500 runs, a note for about one run in five and for some added and removed cells, half of them
stored after their target. The whole line is read the way the viewer pages it (`limit` 5,000, so
two calls); each read is timed with the resolver and with it replaced by one that finds nothing.
Median of `REPEATS` reads each. Acceptance: the resolver adds no more than 10%.
"""

from __future__ import annotations

import random
import statistics
import time

from blaym_notebook_types import TimelineIndexRequest

from blaym_notebook.service import attribution, core
from blaym_notebook.tests.history.scenario import Scenario
from blaym_notebook.tests.service.helpers import TOKEN, Rig, replay

TARGET_EVENTS = 7600
RUNS = 500
REPEATS = 15


def build(seed: int = 11) -> Scenario:
    rnd = random.Random(seed)
    s = Scenario()
    cells = [f"c{i}" for i in range(10)]
    s.start(cells=[(c, f"x{c}") for c in cells])
    s.kernel_start()
    runs = 0
    while s.tick < TARGET_EVENTS:
        r = rnd.random()
        c = rnd.choice(cells)
        if r < RUNS * 3 / TARGET_EVENTS and runs < RUNS:  # a run is three events
            noted = rnd.random() < 0.2
            late = rnd.random() < 0.5
            if noted and not late:
                s.note("ran", cell_id=c)
            rid = s.run(c)
            runs += 1
            s.output(rid, f"out{s.tick}")
            s.finish(rid)
            if noted and late:
                s.note("ran", cell_id=c)
        elif r < 0.25:
            new, code = f"n{s.tick}", f"added {s.tick}"
            if rnd.random() < 0.5:
                s.note("added", code=code)
            s.insert(new, code)
            cells.append(new)
        elif r < 0.27 and len(cells) > 3:
            gone = cells.pop(rnd.randrange(len(cells)))
            s.delete(gone)
            if rnd.random() < 0.5:
                s.note("removed", cell_id=gone)
        elif r < 0.3:
            s.chat(f"m{s.tick}", "hi")
        else:
            s.edit(c, f"v{s.tick}")
    return s


def read_all(rig: Rig) -> int:
    rows, after = 0, None
    while True:
        got = rig.service.timeline_index(TOKEN, TimelineIndexRequest(
            explorationId=rig.exp, branchId=rig.root, **({"fromTick": after} if after else {})))
        rows += len(got.ticks)
        if got.nextTick is None:
            return rows
        after = got.nextTick


def median_ms(fn) -> float:
    times = []
    for _ in range(REPEATS):
        t0 = time.perf_counter()
        fn()
        times.append(time.perf_counter() - t0)
    return statistics.median(times) * 1e3


def main() -> None:
    s = build()
    types = [e.type for e in s.events]
    print(f"events {len(types)}  runs {types.count('run_started')}  notes {types.count('author_noted')}")
    rig = Rig()
    replay(rig, s.events)
    line = rig.service._line(TOKEN, rig.exp, rig.root)
    print(f"targets given an author: {len(attribution.resolve_authors(line))}")
    read_all(rig)  # warm
    with_resolver = median_ms(lambda: read_all(rig))
    resolver_alone = median_ms(lambda: attribution.resolve_authors(line))
    core.resolve_authors = lambda _line: {}
    try:
        without = median_ms(lambda: read_all(rig))
    finally:
        core.resolve_authors = attribution.resolve_authors
    print(f"full line read (2 pages), resolver off: {without:.2f} ms")
    print(f"full line read (2 pages), resolver on:  {with_resolver:.2f} ms")
    print(f"resolver alone, one pass over the line: {resolver_alone:.2f} ms")
    print(f"added: {(with_resolver - without) / without * 100:.1f}%")


if __name__ == "__main__":
    main()
