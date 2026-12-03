"""The demo history bundle: write it from a store, read it back, give its events new ids.

A bundle is a folder: `history.json` (events in tick order as stored, branches, branch names,
the active branch and, per branch, a hash of the notebook rebuilt at the branch's tip) and
`blobs/<hex>` (the stored bytes of every blob an event points at). The service imports it with
`Service.import_history`; `scripts/export_demo.py` writes it. This module holds only the file
format and the pure steps both sides share.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from blaym_notebook_types import BlaymEvent, RebuildOk

from blaym_notebook.ports.blobs import hash_hex
from blaym_notebook.service.blobrefs import is_inline, items_of
from blaym_notebook.service.hydrate import HydratedRebuilder

FORMAT = 1
HISTORY_FILE = "history.json"
BLOBS_DIR = "blobs"

_GROUP_ID = re.compile(r"^(pasted|snapshot):(.+)$")
_GROUP_IN_TEXT = re.compile(r'"(pasted|snapshot):[^"]*"')


class BundleError(Exception):
    """The bundle cannot be written or read, or does not check out."""


@dataclass
class Bundle:
    events: list[dict]  # as stored (with ticks), in tick order
    branches: list[dict]  # {branchId, parentBranchId, parentTick, name}
    branch_names: dict[str, str]
    active_branch_id: str | None
    tips: dict[str, str]
    folder: Path

    def blob_bytes(self, content_hash: str) -> bytes:
        hex_ = hash_hex(content_hash)
        if hex_ is None:
            raise BundleError(f"not a content hash: {content_hash!r}")
        path = self.folder / BLOBS_DIR / hex_
        try:
            return path.read_bytes()
        except OSError as exc:
            raise BundleError(f"blob file missing: {hex_}") from exc


def _dump(ev) -> dict:
    return ev.model_dump(mode="json", exclude_none=True)


def blob_hashes(events) -> list[str]:
    """Content hashes of every non-inline item any event carries (sorted, once each)."""
    found = {it.contentHash for ev in events for it in items_of(ev) if not is_inline(it)}
    return sorted(found)


def tip_hash(state) -> str:
    """sha256 of a rebuilt state. Output groups of pasted cells and snapshots are named after the
    event that made them, and an import gives events new ids, so those names are masked."""
    text = json.dumps(state.model_dump(mode="json", exclude_none=True), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(_GROUP_IN_TEXT.sub(lambda m: f'"{m.group(1)}:*"', text).encode()).hexdigest()


def tip_hashes(events) -> dict[str, str]:
    """Per branch: the hash of the state rebuilt at the branch's last event. `events` are
    contract models with ticks. `BundleError` when a tip cannot be rebuilt."""
    rebuilder = HydratedRebuilder(None)
    rebuilder.add(events)
    last: dict[str, int] = {}
    for ev in events:
        last[ev.branchId] = ev.tick
    tips = {}
    for branch, tick in last.items():
        result = rebuilder.state_at(branch, tick)
        if not isinstance(result, RebuildOk):
            raise BundleError(f"branch {branch} cannot be rebuilt at tick {tick}: {getattr(result, 'status', result)}")
        tips[branch] = tip_hash(result.state)
    return tips


def parse_events(raw_events: list[dict]) -> list:
    """Contract models with ticks 1..n; `BundleError` for an invalid event or a tick that is not its place."""
    models = []
    for i, raw in enumerate(raw_events, start=1):
        if raw.get("tick") != i:
            raise BundleError(f"event {i} has tick {raw.get('tick')}: the bundle must hold ticks 1..n with none missing")
        try:
            models.append(BlaymEvent.model_validate(raw).root)
        except ValueError as exc:
            raise BundleError(f"event {i} is invalid: {exc}") from exc
    return models


def rewrite_ids(raw_events: list[dict], exploration_id: str, new_id: Callable[[], str]) -> list[dict]:
    """Copies of the events with new event ids and the new exploration id. A `runId` of the form
    `pasted:<eventId>` or `snapshot:<eventId>` follows the event it names. Branch ids, run ids,
    cell ids, gap ids and blob hashes stay."""
    ids = {raw["eventId"]: new_id() for raw in raw_events}

    def walk(node: Any) -> Any:
        if isinstance(node, dict):
            out = {}
            for key, value in node.items():
                if key == "explorationId" and isinstance(value, str):
                    value = exploration_id
                elif key == "runId" and isinstance(value, str) and (m := _GROUP_ID.match(value)):
                    value = f"{m.group(1)}:{ids.get(m.group(2), m.group(2))}"
                else:
                    value = walk(value)
                out[key] = value
            return out
        if isinstance(node, list):
            return [walk(v) for v in node]
        return node

    rewritten = []
    for raw in raw_events:
        ev = walk(raw)
        ev["eventId"] = ids[raw["eventId"]]
        rewritten.append(ev)
    return rewritten


def write_bundle(folder: Path | str, event_store, blob_store, exploration_id: str) -> Bundle:
    """Write the history of `exploration_id` into `folder`, replacing an earlier `history.json`
    and `blobs/` there (other files in the folder are left). Refuses (`BundleError`) when a run
    is still running on any branch, a recording gap is open at the active tip (except a trailing
    `switched_off` gap start, which is left out), a tick is missing,
    or a blob is unreadable."""
    folder = Path(folder)
    record = event_store.exploration(exploration_id)
    if record is None:
        raise BundleError(f"unknown history {exploration_id}")
    events = event_store.events_for(exploration_id)
    # The owner's own switch-off at the end of recording is not part of the demo: leave that one
    # last event out, so the bundle's tips and hashes are computed without the open gap.
    if events and events[-1].branchId == record.active_branch_id and events[-1].type == "recording_gap_started":
        payload = _dump(events[-1]).get("payload", {})
        if payload.get("reason") == "switched_off":
            events = events[:-1]
    parse_events([_dump(ev) for ev in events])  # ticks 1..n, all valid
    rebuilder = HydratedRebuilder(None)
    rebuilder.add(events)
    last: dict[str, int] = {}
    for ev in events:
        last[ev.branchId] = ev.tick
    for branch, tick in last.items():
        result = rebuilder.state_at(branch, tick)
        if not isinstance(result, RebuildOk):
            raise BundleError(f"branch {branch} cannot be rebuilt")
        if any(r.status.root == "running" for r in result.state.runs):
            raise BundleError(f"a run is still running on branch {branch}")
        if branch == record.active_branch_id and any(g.endedTick is None for g in result.state.gaps):
            raise BundleError("a recording gap is open at the tip of the active branch")
    blobs: dict[str, bytes] = {}
    for content_hash in blob_hashes(events):
        blobs[content_hash] = blob_store.read(exploration_id, content_hash)
    history = {
        "format": FORMAT,
        "events": [_dump(ev) for ev in events],
        "branches": [{"branchId": b.branch_id, "parentBranchId": b.parent_branch_id,
                      "parentTick": b.parent_tick, "name": b.name} for b in event_store.branches(exploration_id)],
        "branchNames": event_store.branch_names(exploration_id),
        "activeBranchId": record.active_branch_id,
        "tips": tip_hashes(events),
    }
    folder.mkdir(parents=True, exist_ok=True)
    shutil.rmtree(folder / BLOBS_DIR, ignore_errors=True)
    (folder / BLOBS_DIR).mkdir()
    for content_hash, data in blobs.items():
        (folder / BLOBS_DIR / hash_hex(content_hash)).write_bytes(data)
    (folder / HISTORY_FILE).write_text(json.dumps(history, sort_keys=True, separators=(",", ":")), encoding="utf-8")
    return load_bundle(folder)


def load_bundle(folder: Path | str) -> Bundle:
    folder = Path(folder)
    try:
        data = json.loads((folder / HISTORY_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise BundleError(f"cannot read {HISTORY_FILE}: {exc}") from exc
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise BundleError("not a history bundle of format 1")
    try:
        return Bundle(
            events=list(data["events"]), branches=list(data["branches"]), branch_names=dict(data["branchNames"]),
            active_branch_id=data.get("activeBranchId"), tips=dict(data["tips"]), folder=folder)
    except (KeyError, TypeError, ValueError) as exc:
        raise BundleError(f"{HISTORY_FILE} is incomplete: {exc}") from exc
