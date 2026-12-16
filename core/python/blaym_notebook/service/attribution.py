"""Who did a run, an added cell or a removal, from the `author_noted` events on a line.

Pure: no store, no lock, no clock. An editor notes an action (`ran`, `added`, `removed`) with its
author; the target it names is stored separately, before or after the note. Each note is paired
with one target on the same line:

* `ran` with a `run_started` of the noted cell, `removed` with a `cell_deleted` of the noted cell,
  `added` with the `cell_inserted` of the noted cell when the note names a cell, else with a
  `cell_inserted` whose code is exactly the noted code;
* the first unpaired target at or after the note, else the latest unpaired target before it (a
  target stored before its note arrived); notes take targets in tick order, so the first note wins;
* each target is paired once. The note's author replaces only a target's `unknown`; a target with
  a known author keeps it. Notes with no author, or naming no cell or code, pair with nothing.

One pass to find the notes, one to group the noted keys' events, one per key: linear in the line.
"""

from __future__ import annotations

from collections import defaultdict, deque
from typing import Any

_TARGET_ACTION = {"run_started": "ran", "cell_inserted": "added", "cell_deleted": "removed"}


def _value(x: Any):
    return getattr(x, "value", x)


def _author(event) -> str:
    hint = event.authorHint
    return "unknown" if hint is None else _value(hint)


def _note_key(note):
    """The key of the target a note names, or None when it names nothing or has no author."""
    p = note.payload
    action = _value(p.action)
    if action == "added" and p.cellId is None:
        key = (action, "code", p.code)
    else:
        key = (action, "cell", p.cellId)
    if key[2] is None or _author(note) == "unknown":
        return None
    return key


def _target_keys(event) -> tuple:
    """The keys a target can be named by: an inserted cell by its id or by its code."""
    action = _TARGET_ACTION[event.type]
    if action == "added":
        return (action, "cell", event.payload.cellId), (action, "code", event.payload.code)
    return ((action, "cell", event.payload.cellId),)


def _pairs(items: list) -> list[tuple]:
    """`(note, target)` pairs for one key's notes and targets, given in tick order."""
    pairs: list[tuple] = []
    waiting: deque = deque()
    paired: set[int] = set()
    for event, is_note in items:  # forward: each note takes the first unpaired target after it
        if is_note:
            waiting.append(event)
        elif waiting:
            pairs.append((waiting.popleft(), event))
            paired.add(event.tick)
    if not waiting:
        return pairs
    left = {note.tick for note in waiting}
    before: list = []
    for event, is_note in items:  # backward: a note left over takes the latest unpaired target before it
        if not is_note:
            if event.tick not in paired:
                before.append(event)
        elif event.tick in left and before:
            pairs.append((event, before.pop()))
    return pairs


def resolve_authors(line) -> dict[int, tuple[str, str | None]]:
    """`{target tick: (author, confidence)}` for the targets a note gives an author to.

    `line`: the branch's line of events in tick order."""
    notes = [ev for ev in line if ev.type == "author_noted"]
    if not notes:
        return {}
    by_key: dict[tuple, list] = defaultdict(list)
    for note in notes:
        key = _note_key(note)
        if key is not None:
            by_key[key] = []
    for event in line:  # every noted key's notes and targets, in tick order
        if event.type == "author_noted":
            key = _note_key(event)
            if key is not None:
                by_key[key].append((event, True))
        elif event.type in _TARGET_ACTION:
            for key in _target_keys(event):
                if key in by_key:
                    by_key[key].append((event, False))
    out: dict[int, tuple[str, str | None]] = {}
    for items in by_key.values():
        if len(items) < 2:
            continue
        for note, target in _pairs(items):
            if _author(target) == "unknown" and target.tick not in out:
                conf = note.authorConfidence
                out[target.tick] = (_author(note), None if conf is None else _value(conf))
    return out
