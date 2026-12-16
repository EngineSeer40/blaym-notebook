"""the timeline index and events-between reads.

One row per event type for the classification, one agreement test against the reference rebuilder
(tick order, branch ownership, run results), and the limits.
"""

from __future__ import annotations

import pytest

from blaym_notebook_types import EventsBetweenRequest, TimelineIndexRequest

from blaym_notebook.tests.history.scenario import Scenario, output_item
from blaym_notebook.tests.service.helpers import TOKEN, Rig, replay


# (event type, how to pick it among the scenario's events) -> expected kind


def ticks_of(response):
    return [t.root for t in response.ticks]


@pytest.fixture
def seeded():
    rig = Rig()
    s = Scenario()
    s.start(cells=[("c1", "x = 0")])
    for i in range(1, 12):
        s.edit("c1", f"x = {i}")
    replay(rig, s.events)
    return rig, rig.root


def test_limits_and_windows(seeded):
    rig, root = seeded
    svc = rig.service

    def idx(**kw):
        return svc.timeline_index(TOKEN, TimelineIndexRequest(explorationId=rig.exp, branchId=root, **kw))

    assert ticks_of(idx()) == list(range(1, 13)) and not idx().truncated
    cut = idx(limit=5)
    assert ticks_of(cut) == [1, 2, 3, 4, 5] and cut.truncated and cut.nextTick == 6
    rest = idx(fromTick=cut.nextTick, toTick=9)  # both ends inclusive
    assert ticks_of(rest) == [6, 7, 8, 9] and not rest.truncated and rest.nextTick is None
    assert ticks_of(idx(fromTick=50)) == [] and idx(fromTick=50).kinds == []

    def between(**kw):
        return svc.events_between(TOKEN, EventsBetweenRequest(
            explorationId=rig.exp, branchId=root, fromTick=3, toTick=10, **kw))

    full = between()
    assert [e.root.tick for e in full.events] == list(range(3, 11)) and not full.truncated
    part = between(maxEvents=3)
    assert [e.root.tick for e in part.events] == [3, 4, 5] and part.truncated and part.nextTick == 6




def test_cell_positions_fold_across_snapshot_insert_move_delete():
    rig = Rig()
    s = Scenario()
    s.start(cells=[("a", "1"), ("b", "2")])  # tick 1: [a, b]
    s.insert("c", "3", index=1)  # 2: [a, c, b], c at 1
    s.edit("b", "22")  # 3: b at 2
    s.move("b", 2, 0)  # 4: [b, a, c], b at 0
    s.run("a")  # 5: no cell position
    s.delete("c")  # 6 (after run's end events): c was at 2, then 2 cells
    replay(rig, s.events)
    got = rig.service.timeline_index(TOKEN, TimelineIndexRequest(explorationId=rig.exp, branchId=rig.root))
    def pos(r):
        return list(zip([None if i is None else i.root for i in r.cellIndexes], [n.root for n in r.cellCounts]))

    at = dict(zip(ticks_of(got), pos(got)))
    assert [at[t] for t in (1, 2, 3, 4)] == [(None, 2), (1, 3), (2, 3), (0, 3)]
    assert at[5] == (None, 3) and at[6] == (2, 2)
    windowed = rig.service.timeline_index(
        TOKEN, TimelineIndexRequest(explorationId=rig.exp, branchId=rig.root, fromTick=3, toTick=4))
    assert pos(windowed) == [(2, 3), (0, 3)]


def test_noted_runs_and_added_cells_take_the_notes_author_in_either_order():
    rig = Rig()
    s = Scenario()
    secret = 'api_key = "sk-abcdefghijklmnopqrstuvwxyz0123456789"'
    s.start(cells=[("c1", "x = 1"), ("c2", "y = 2")])
    s.note("ran", cell_id="c1")
    s.run("c1")  # the note arrived first
    s.run("c2")
    s.note("ran", cell_id="c2")  # the run was stored before its note
    s.note("added", code=secret)
    s.insert("c3", secret)  # matched by its code, hidden the same way in both
    s.run("c1")  # no note
    s.note("added", cell_id="c4", author="person")
    s.insert("c4")  # two empty cells, each named by its own id
    s.insert("c5")
    s.note("added", cell_id="c5", author="person")  # the note came after its insert
    replay(rig, s.events)
    got = rig.service.timeline_index(TOKEN, TimelineIndexRequest(explorationId=rig.exp, branchId=rig.root))
    row = dict(zip(ticks_of(got), zip(got.kinds, got.authors, got.confidences)))

    def said(tick):
        kind, author, conf = row[tick]
        return kind.value, author.value, conf and conf.value

    assert [said(t) for t in (3, 4, 7, 8)] == [
        ("run_started", "ai", "known"), ("run_started", "ai", "known"),
        ("insert", "ai", "known"), ("run_started", "unknown", None)]
    assert [said(t) for t in (10, 11)] == [("insert", "person", "known")] * 2
    assert said(2)[0] == said(5)[0] == said(6)[0] == "other"
    assert "sk-" not in rig.stored()[5].payload.code


def test_outputs_changed_marks_only_runs_whose_outputs_differ_from_before():
    rig = Rig()
    s = Scenario()
    s.start(cells=[("a", "1"), ("b", "2")])  # 1
    s.insert("p", "3", outputs=["same"])  # 2: pasted with outputs
    r1 = s.run("a")
    s.output(r1, "hello")
    f1 = s.finish(r1)  # first run over no outputs: new -> true
    r2 = s.run("a")
    s.output(r2, "hello")
    f2 = s.finish(r2)  # rerun, same outputs -> false
    r3 = s.run("a")
    s.output(r3, "other")
    f3 = s.finish(r3)  # new outputs -> true
    r4 = s.run("b")
    f4 = s.finish(r4)  # no outputs before or after -> false
    r5 = s.run("p")
    s.output(r5, "same")
    f5 = s.finish(r5)  # identical to the pasted outputs -> false
    s.run("a")  # never finishes in the window
    replay(rig, s.events)

    def idx(**kw):
        return rig.service.timeline_index(
            TOKEN, TimelineIndexRequest(explorationId=rig.exp, branchId=rig.root, **kw))

    got = idx()
    flags = dict(zip(ticks_of(got), got.outputsChanged))
    assert [flags[f.tick] for f in (f1, f2, f3, f4, f5)] == [True, False, True, False, False]
    assert sum(v is not None for v in got.outputsChanged) == 5  # starts, outputs, inserts: null
    late = idx(fromTick=f3.tick)  # folded from the line's start, emitted for the window
    assert [v for v in late.outputsChanged if v is not None] == [True, False, False]
    assert idx(toTick=2).outputsChanged is None  # no run ends in the window: column omitted

    # Snapshots: a recorded code cell keeps its outputs (the snapshot's copy is ignored); a code cell
    # first seen in a snapshot takes the snapshot's outputs.
    rig2 = Rig()
    s2 = Scenario()
    s2.start(cells=[("k", "1")])
    rk = s2.run("k")
    s2.output(rk, "kept")
    s2.finish(rk)  # recorded outputs ["kept"]
    cells = [Scenario._cell("k", "1"), Scenario._cell("n", "2")]
    for c, text in zip(cells, ("other", "fresh")):  # k: snapshot copy differs; n: new, with outputs
        c["outputs"] = [{"runId": "snapshot:x", "items": [output_item(text)]}]
    s2._emit("notebook_snapshot", {"path": "analysis.ipynb", "notebookMetadata": {}, "kernelName": "python3",
                                   "language": "python", "cells": cells}, revs={"k": 1, "n": 1})
    rk2 = s2.run("k")
    s2.output(rk2, "kept")
    fk = s2.finish(rk2)  # reproduces recorded -> false
    rn = s2.run("n")
    s2.output(rn, "fresh")
    fn = s2.finish(rn)  # equals the snapshot's -> false
    replay(rig2, s2.events)
    got2 = rig2.service.timeline_index(TOKEN, TimelineIndexRequest(explorationId=rig2.exp, branchId=rig2.root))
    flags2 = dict(zip(ticks_of(got2), got2.outputsChanged))
    assert (flags2[fk.tick], flags2[fn.tick]) == (False, False)
