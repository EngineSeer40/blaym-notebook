"""Which chat turn a change or run came from, from the chat events and the AI's events on a line.

Pure: no store, no lock, no clock. The chat reader stamps every reply and tool-call message with
`links.chatTurnId`, and stores each tool call's final state (the latest `toolCalls` of a message
replaces the earlier). Only a `completed` call links anything:

* an AI `cell_source_changed` matches a call by cell id and code; an AI `cell_inserted` matches an
  `added` call by its cell id, or by its code when the call names no cell; an AI `run_started`
  matches a `ran` call by cell id. "AI" is the line's resolved author (`attribution`), so a person's
  edit with the same code matches nothing;
* calls and changes of one key pair in order (the first call with the first change), so each call
  links at most one change of each kind. Stored order does not matter: chat stored before or after
  the change gives the same answer;
* a chat entry carries its own `links.chatTurnId`.

One pass over the line for the chat, one for the changes: linear in the line.
"""

from __future__ import annotations

from collections import defaultdict, deque
from typing import Any

_CHAT = ("chat_message_added", "chat_message_updated")


def _value(x: Any):
    return getattr(x, "value", x)


def _is_ai(event, attributed: dict) -> bool:
    given = attributed.get(event.tick)
    author = given[0] if given is not None else event.authorHint
    return _value(author) == "ai" if author is not None else False


def _calls(line) -> list[tuple[str, Any]]:
    """`(turn, completed tool call)` for every message with a turn, in stored order."""
    messages: dict[tuple, list] = {}
    for ev in line:
        if ev.type in _CHAT:
            p = ev.payload
            state = messages.setdefault((p.chatSource, p.messageId), [None, ()])
            if ev.links is not None and ev.links.chatTurnId is not None:
                state[0] = ev.links.chatTurnId
            if p.toolCalls is not None:
                state[1] = p.toolCalls
    return [(turn, call) for turn, calls in messages.values() if turn is not None
            for call in calls if _value(call.status) == "completed"]


def resolve_turns(line, attributed: dict) -> dict[int, str]:
    """`{tick: chat turn id}` for the chat entries and the AI changes and runs a tool call made.

    `line`: the branch's line in tick order; `attributed`: `attribution.resolve_authors(line)`."""
    out = {ev.tick: ev.links.chatTurnId for ev in line
           if ev.type in _CHAT and ev.links is not None and ev.links.chatTurnId is not None}
    edits: dict[tuple, deque] = defaultdict(deque)
    adds: dict[tuple, deque] = defaultdict(deque)
    runs: dict[str, deque] = defaultdict(deque)
    for turn, call in _calls(line):
        action = _value(call.action)
        if action == "edited" and call.cellId is not None and call.code is not None:
            edits[(call.cellId, call.code)].append(turn)
        elif action == "added" and (call.cellId is not None or call.code is not None):
            adds[("cell", call.cellId) if call.cellId is not None else ("code", call.code)].append(turn)
        elif action == "ran" and call.cellId is not None:
            runs[call.cellId].append(turn)
    if not (edits or adds or runs):
        return out
    for ev in line:
        if ev.type == "cell_source_changed":
            queue = edits.get((ev.payload.cellId, ev.payload.code))
        elif ev.type == "cell_inserted":
            queue = adds.get(("cell", ev.payload.cellId)) or adds.get(("code", ev.payload.code))
        elif ev.type == "run_started":
            queue = runs.get(ev.payload.cellId)
        else:
            continue
        if queue and _is_ai(ev, attributed):
            out[ev.tick] = queue.popleft()
    return out
