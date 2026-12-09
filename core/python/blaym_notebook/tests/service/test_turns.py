"""Changes and runs linked to the chat turn that made them, through the timeline index."""

from __future__ import annotations

from blaym_notebook_types import TimelineIndexRequest

from blaym_notebook.tests.history.scenario import Scenario
from blaym_notebook.tests.service.helpers import TOKEN, Rig, replay


def call(tid, action, cell_id, code=None, status="completed"):
    return {"toolCallId": tid, "title": tid, "status": status, "action": action,
            "cellId": cell_id, **({"code": code} if code is not None else {})}


def turn_of(rig):
    got = rig.service.timeline_index(TOKEN, TimelineIndexRequest(explorationId=rig.exp, branchId=rig.root))
    return dict(zip([t.root for t in got.ticks], got.chatTurnIds or [None] * len(got.ticks)))


def test_a_turns_edit_add_and_run_carry_its_id():
    s = Scenario()
    s.start(cells=[("c1", "x = 0")])
    s.chat("p1", "do it", turn="p1")
    p = s.chat("r1", "done", sender="agent", kind="agent", turn="p1", tool_calls=[
        call("t1", "edited", "c1", "x = 1"), call("t2", "added", "c2", "y = 2"), call("t3", "ran", "c1")])
    edit = s.edit("c1", "x = 1", author="ai")
    add = s.insert("c2", "y = 2", author="ai")
    s.note("ran", cell_id="c1")
    s.run("c1")
    run = s.events[-1]
    rig = Rig()
    replay(rig, s.events)
    got = turn_of(rig)
    assert got[1] is None and got[2] == "p1" and got[p.tick] == "p1"
    assert [got[e.tick] for e in (edit, add, run)] == ["p1", "p1", "p1"]


def test_rejected_call_and_person_edit_with_same_code_carry_none():
    s = Scenario()
    s.start(cells=[("c1", "x = 0"), ("c2", "z = 0")])
    s.chat("p1", "do it", turn="p1")
    s.chat("r1", "no", sender="agent", kind="agent", turn="p1", tool_calls=[
        call("t1", "edited", "c1", "x = 1", status="failed"), call("t2", "edited", "c2", "z = 1")])
    rejected = s.edit("c1", "x = 1", author="ai")
    person = s.edit("c2", "z = 1", author="person")
    rig = Rig()
    replay(rig, s.events)
    got = turn_of(rig)
    assert got[rejected.tick] is None and got[person.tick] is None


def test_chat_stored_after_the_changes_still_links():
    s = Scenario()
    s.start(cells=[("c1", "x = 0")])
    edit = s.edit("c1", "x = 1", author="ai")
    s.chat("r1", "working", sender="agent", kind="agent", turn="p1")
    s.chat_update("r1", "done", turn="p1", tool_calls=[call("t1", "edited", "c1", "x = 1")])
    rig = Rig()
    replay(rig, s.events)
    assert turn_of(rig)[edit.tick] == "p1"
