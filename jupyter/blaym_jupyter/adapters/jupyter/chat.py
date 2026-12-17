"""Jupyter AI's chat files: the Jupyter binding of the chat watcher.

A `.chat` file is plain JSON (`messages`, `users`, `attachments`, `metadata`); nothing from
`jupyterlab_chat` or `jupyter_ai` is imported. A chat touches a notebook when the notebook is
attached to it or any of its tool calls (reads included) names the notebook as its `file_path` or
`notebook_path`; the notebook is found through the registry, and only recorded notebooks are linked. The chat is read
whole for each notebook it touches. A reply or tool-call message belongs to the turn of the latest
prompt before it (a prompt is its own turn); queued prompts are not untangled.

A message's tool calls are laid out in one of two ways, and one file can hold both: Jupyter AI
3.2.0 writes `metadata.tool_calls` with snake_case keys, 3.3.0 writes
`mime_model.metadata["application/vnd.jupyter.chat.components"].toolCalls` with camelCase keys.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Any, Optional

from blaym_notebook.api.bound import ServiceProbe
from blaym_notebook.recording.chat import ChatDetector, ChatMessage
from blaym_notebook.recording.chat_watcher import ChatWatcher

log = logging.getLogger("blaym_jupyter.chat")

CHAT_SOURCE = "jupyter-ai"
_ACTIONS = {"add_cell": "added", "insert_cell": "added", "edit_cell": "edited",
            "run_cell": "ran", "delete_cell": "removed"}
_STATUSES = {"in_progress", "completed", "failed"}
_COMPONENTS = "application/vnd.jupyter.chat.components"
_CAMEL = {"toolCallId": "tool_call_id", "rawInput": "raw_input", "rawOutput": "raw_output"}


def _json(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value


def _text(value: Any) -> Optional[str]:
    if value is None:
        return None
    return value if isinstance(value, str) else json.dumps(value)


def _tool_calls(message: dict[str, Any]) -> list[dict[str, Any]]:
    """A message's raw tool calls from either layout, with the 3.2.0 keys."""
    calls = (message.get("metadata") or {}).get("tool_calls")
    if calls:
        return calls
    components = ((message.get("mime_model") or {}).get("metadata") or {}).get(_COMPONENTS) or {}
    return [{_CAMEL.get(k, k): v for k, v in c.items()} for c in components.get("toolCalls") or []]


class JupyterAiReader:
    """`ChatReader` for `.chat` files under `base_dir`."""

    def __init__(self, registry: Any, base_dir: Path):
        self._reg, self._base = registry, Path(base_dir)

    def __call__(self, path: Path) -> dict[str, list[ChatMessage]]:
        chat = json.loads(path.read_bytes())
        raw_messages = chat["messages"]
        calls = [(m, [self._call(c) for c in _tool_calls(m)]) for m in raw_messages]
        notebooks: dict[str, str] = {}  # notebook id -> its path, for the notebooks the chat touches
        paths = [a.get("value") for a in (chat.get("attachments") or {}).values()
                 if isinstance(a, dict) and a.get("type") == "notebook"]
        paths += [c["path"] for _, cs in calls for c in cs if c["path"]]
        for p in paths:
            nb_id = self._reg.notebook_id_for_path(self._relative(p))
            if nb_id is not None and self._reg.recording(nb_id):
                notebooks[nb_id] = p
        return {nb_id: self._messages(chat, calls, nb_id) for nb_id in notebooks}

    def _relative(self, path: str) -> str:
        p = Path(path)
        if p.is_absolute():
            try:
                return str(p.resolve().relative_to(self._base.resolve()))
            except ValueError:
                return path
        return os.path.normpath(path)

    def _call(self, raw: dict[str, Any]) -> dict[str, Any]:
        inp = raw.get("raw_input") if isinstance(raw.get("raw_input"), dict) else {}
        out = _json(raw.get("raw_output"))
        result = out.get("result") if isinstance(out, dict) else None
        title = raw.get("title") or ""
        action = _ACTIONS.get(title.rsplit("__", 1)[-1], "other")
        cell = result.get("cellId") if isinstance(result, dict) else None
        if action != "added":  # an add's input `cell_id` is the neighbour it is placed next to
            cell = inp.get("cell_id") or cell
        return {
            "id": raw.get("tool_call_id") or title, "title": title,
            "status": raw.get("status") if raw.get("status") in _STATUSES else "in_progress",
            "action": action,
            "path": inp.get("file_path") or inp.get("notebook_path"),
            "cell": cell,
            "code": inp.get("content") if isinstance(inp.get("content"), str) else None,
            "output": _text(raw.get("raw_output")),
        }

    def _messages(self, chat: dict[str, Any], calls: list, nb_id: str) -> list[ChatMessage]:
        users, sessions = chat.get("users") or {}, (chat.get("metadata") or {}).get("acp_session_ids") or {}
        conversation = (chat.get("metadata") or {}).get("id")
        messages, turn = [], None
        for raw, parsed in calls:
            sender = raw.get("sender", "")
            user = users.get(sender) or {}
            bot = bool(user.get("bot"))
            if not bot:
                turn = raw["id"]
            messages.append(ChatMessage(
                chat_source=CHAT_SOURCE, message_id=raw["id"],
                sender=user.get("display_name") or user.get("name") or sender,
                sender_kind="agent" if bot else "person", body=raw.get("body") or "",
                chat_time_ms=int(float(raw.get("time") or 0) * 1000),
                agent_session_id=sessions.get(sender), conversation_id=conversation,
                tool_calls=[self._contract_call(c, nb_id) for c in parsed], turn_id=turn))
        return messages

    def _contract_call(self, c: dict[str, Any], nb_id: str) -> dict[str, Any]:
        call: dict[str, Any] = {"toolCallId": c["id"], "title": c["title"], "status": c["status"],
                                "action": c["action"]}
        mine = c["path"] and self._reg.notebook_id_for_path(self._relative(c["path"])) == nb_id
        if mine and c["cell"]:
            call["cellId"] = self._reg.alias_for(nb_id, c["cell"])
        if c["code"] is not None:
            call["code"] = c["code"]
        if c["output"] is not None:
            call["output"] = c["output"]
        return call


def stored_chat(host: Any):
    """`StoredChat`: the chat already in a notebook's history, read from its newest state."""
    probe = ServiceProbe(host.service, host.credential())

    def read(nb_id: str) -> list[ChatMessage]:
        state = probe.tip(nb_id)
        if state is None:
            return []
        out = []
        for m in state.chat:
            calls = [c.model_dump(mode="json", exclude_none=True) for c in m.toolCalls or []]
            out.append(ChatMessage(
                chat_source=m.chatSource, message_id=m.messageId, sender=m.sender,
                sender_kind=m.senderKind.value,
                body=m.body, chat_time_ms=m.chatTimeMs, agent_session_id=m.agentSessionId,
                conversation_id=m.conversationId, tool_calls=calls))
        return out

    return read


def install_chat_watcher(server_app: Any, host: Any) -> ChatWatcher:
    from blaym_notebook.ports.clock import SystemClock
    from blaym_notebook.recording.ids import RandomIds
    from blaym_notebook.recording.scheduler import ThreadScheduler

    from .host import SERVER_EDITOR

    base = Path(server_app.root_dir)
    detector = ChatDetector(SystemClock(), RandomIds(), editor=SERVER_EDITOR)
    watcher = ChatWatcher(host.registry, host.sink, detector, JupyterAiReader(host.registry, base),
                          stored_chat(host), ThreadScheduler(), base, suffix=".chat",
                          debounce_ms=host.config.chat_debounce_ms)
    watcher.start()
    log.info("watching chat files: %s", watcher.status()["reason"])
    return watcher
