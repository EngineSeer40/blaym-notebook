"""The chat detector: added then updated, quiet re-reads, one gap, and the storage path."""

from __future__ import annotations

from dataclasses import replace

from blaym_notebook_types import StoreLimits

from blaym_notebook.recording.chat import ChatDetector, ChatMessage
from blaym_notebook.tests.history.scenario import Scenario
from blaym_notebook.tests.service.helpers import Rig

SECRET = "ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5"


class Ids:
    def __init__(self):
        self.n = 0

    def new(self):
        self.n += 1
        return f"00000000-0000-4000-8000-{self.n:012d}"


class Clock:
    def now_ms(self):
        return 1000


def detector():
    return ChatDetector(Clock(), Ids(), editor="jupyterlab")


def reply(**kw):
    base = dict(chat_source="jupyter-ai", message_id="m2", sender="agent", sender_kind="agent",
                body="working", chat_time_ms=5, conversation_id="conv-1", turn_id="m1")
    return ChatMessage(**{**base, **kw})


def test_new_then_changed_message_gives_added_then_updated():
    d, m = detector(), reply()
    first = d.read("nb", [m])
    assert [e["type"] for e in first] == ["chat_message_added"]
    assert first[0]["links"] == {"chatTurnId": "m1"} and first[0]["payload"]["conversationId"] == "conv-1"
    call = {"toolCallId": "t1", "title": "run", "status": "completed", "action": "ran", "code": "x = 1"}
    second = d.read("nb", [replace(m, body="done", tool_calls=(call,))])
    assert [e["type"] for e in second] == ["chat_message_updated"]
    assert second[0]["payload"]["body"] == "done" and second[0]["payload"]["toolCalls"] == [call]


def test_unchanged_reread_gives_nothing():
    d, m = detector(), reply()
    first = d.read("nb", [m])
    assert d.read("nb", [m]) == []
    fresh = detector()
    fresh.seed("nb", [m])
    assert fresh.read("nb", [m]) == []  # after a restart, seeded from the stored chat
    assert detector().read("nb", [m])[0]["eventId"] == first[0]["eventId"]  # unseeded: same id, deduplicated
    assert [e["type"] for e in d.read("other", [m])] == ["chat_message_added"]  # linked late: sent whole once


def test_failure_gives_one_gap_and_recovery_closes_it():
    d = detector()
    opened = d.failed("nb")
    assert [e["type"] for e in opened] == ["recording_gap_started"] and opened[0]["payload"]["source"] == "chat"
    assert d.failed("nb") == []
    closed = d.read("nb", [reply()])
    assert [e["type"] for e in closed] == ["recording_gap_ended", "chat_message_added"]
    assert closed[0]["payload"]["gapId"] == opened[0]["payload"]["gapId"]


def test_tool_call_secret_hidden_and_long_output_cut_through_the_service():
    rig = Rig(limits=StoreLimits(chatMessageMaxBytes=200))
    s = Scenario()
    s.start(cells=[("c1", "x = 1")])
    call = {"toolCallId": "t1", "title": "run", "status": "completed", "action": "ran",
            "code": f"token = '{SECRET}'", "output": "line\n" * 200 + SECRET}
    events = detector().read(rig.exp, [reply(tool_calls=(call,))])
    out = rig.outcomes(list(s.events) + events)
    assert all(o.status == "accepted" for o in out), out
    stored = [e for e in rig.stored() if e.type == "chat_message_added"][0].payload.toolCalls[0]
    assert SECRET not in stored.code and SECRET not in stored.output
    assert len(stored.output.encode()) <= 200 and stored.output.endswith("bytes not stored]")
