"""A chat's messages turned into events.

Neutral and pure apart from the injected clock and ids: `ChatDetector.read` takes a conversation's
whole message list (what a reader parsed from the chat's own file) and the notebook it belongs to,
and returns the events to store. It remembers what it sent per notebook, so an unchanged re-read
gives nothing and a chat first linked late is sent whole once. Which turn a message belongs to is
decided by the reader (it is agent-specific) and arrives as `turn_id`. After a restart the caller
`seed`s the detector with the stored chat; message event ids are deterministic (uuid5), so a re-add
that slips past the seed is a duplicate the service drops, never a second stored message.
"""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Any, Optional, Sequence

from .ports import Clock, Ids


@dataclass(frozen=True)
class ChatMessage:
    """One message, in the fields of the contract's chat payloads. `tool_calls` are `ChatToolCall`
    mappings (contract field names)."""

    chat_source: str
    message_id: str
    sender: str
    sender_kind: str  # "person" | "agent"
    body: str
    chat_time_ms: int
    agent_session_id: Optional[str] = None
    conversation_id: Optional[str] = None
    tool_calls: Sequence[dict[str, Any]] = ()
    turn_id: Optional[str] = None  # the prompt this message belongs to, stamped as `links.chatTurnId`


_NAMESPACE = uuid.UUID("5d1f6c0e-3b7a-4c52-9e4d-b1a7c6f08e21")


def _state(m: ChatMessage) -> str:
    return json.dumps([m.body, list(m.tool_calls)], sort_keys=True, default=str)


class ChatDetector:
    def __init__(self, clock: Clock, ids: Ids, *, editor: str, origin_id: str = "blaym-chat"):
        self._clock, self._ids, self._editor, self._origin = clock, ids, editor, origin_id
        self._sent: dict[tuple[str, str, str], str] = {}  # (notebook, source, message) -> state sent
        self._gaps: dict[str, str] = {}  # notebook id -> open gap id

    def read(self, notebook_id: str, messages: Sequence[ChatMessage]) -> list[dict[str, Any]]:
        """Events for what is new or changed since the last good read (closing an open gap first)."""
        events: list[dict[str, Any]] = []
        gap = self._gaps.pop(notebook_id, None)
        if gap is not None:
            events.append(self._event("recording_gap_ended", notebook_id, {"gapId": gap}))
        for m in messages:
            key = (notebook_id, m.chat_source, m.message_id)
            state = _state(m)
            before = self._sent.get(key)
            if before == state:
                continue
            self._sent[key] = state
            calls = [dict(c) for c in m.tool_calls]
            if before is None:
                payload: dict[str, Any] = {
                    "chatSource": m.chat_source, "messageId": m.message_id, "sender": m.sender,
                    "senderKind": m.sender_kind, "body": m.body, "chatTimeMs": m.chat_time_ms}
                for field, value in (("agentSessionId", m.agent_session_id),
                                     ("conversationId", m.conversation_id)):
                    if value is not None:
                        payload[field] = value
                if calls:
                    payload["toolCalls"] = calls
                events.append(self._event("chat_message_added", notebook_id, payload, m.turn_id,
                                          self._det_id(notebook_id, m, "added")))
            else:
                events.append(self._event("chat_message_updated", notebook_id, {
                    "chatSource": m.chat_source, "messageId": m.message_id, "body": m.body,
                    "toolCalls": calls}, m.turn_id, self._det_id(notebook_id, m, "updated", state)))
        return events

    def seed(self, notebook_id: str, messages: Sequence[ChatMessage]) -> None:
        """Record what is already stored for the notebook, so the next read sends only changes."""
        for m in messages:
            self._sent[(notebook_id, m.chat_source, m.message_id)] = _state(m)

    def failed(self, notebook_id: str) -> list[dict[str, Any]]:
        """The chat could not be read: one open `chat` gap (nothing more while it stays open)."""
        if notebook_id in self._gaps:
            return []
        gap = self._ids.new()
        self._gaps[notebook_id] = gap
        return [self._event("recording_gap_started", notebook_id,
                            {"gapId": gap, "source": "chat", "reason": "unknown"})]

    @staticmethod
    def _det_id(notebook_id: str, m: ChatMessage, kind: str, state: str = "") -> str:
        return str(uuid.uuid5(_NAMESPACE, json.dumps([kind, notebook_id, m.chat_source, m.message_id, state])))

    def _event(self, type_: str, notebook_id: str, payload: dict[str, Any],
               turn_id: Optional[str] = None, event_id: Optional[str] = None) -> dict[str, Any]:
        event = {"schemaVersion": 2, "eventId": event_id or self._ids.new(), "explorationId": notebook_id,
                 "wallTimeMs": self._clock.now_ms(), "userId": "local", "workspaceId": "local",
                 "originId": self._origin, "editor": self._editor, "type": type_, "payload": payload}
        if turn_id is not None:
            event["links"] = {"chatTurnId": turn_id}
        return event


__all__ = ["ChatDetector", "ChatMessage"]
