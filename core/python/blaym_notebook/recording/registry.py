"""The notebook registry.

One small record per notebook, kept behind `RegistryStore`; which recorder instance is the
active one is held in memory only (a server restart forgets it, and the heartbeat's
`needsRegister` brings every recorder back). Records are never deleted. Blaym writes nothing
into notebook files: identity is decided here from the path and the content fingerprint.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass, field
from typing import Any, Callable, Literal, Optional

from blaym_notebook_types import (
    NotebookNotice,
    NotebookRegistration,
    NotebookStatus,
)

from .identity import CONFIDENT_SHARE, cell_ids_stable, cell_share, fingerprint_dict, held_share, match_record, notebook_fingerprint
from .outside import NotebookParseError, content_hash, parse_notebook
from .ports import Clock, Ids, RegistryStore, StateProbe

RECORD_VERSION = 2
DEFAULT_ALIVE_WINDOW_MS = 90_000

_REQUIRED = ("notebookId", "recording", "createdMs", "fingerprint")


@dataclass
class _Live:
    holder: Optional[str] = None
    seen: dict[str, int] = field(default_factory=dict)  # instance id -> last heard (ms)
    resync: set[str] = field(default_factory=set)  # instances that should send a snapshot
    aliases: dict[str, str] = field(default_factory=dict)


class Registry:
    def __init__(
        self,
        store: RegistryStore,
        clock: Clock,
        ids: Ids,
        *,
        probe: Optional[StateProbe] = None,
        alive_window_ms: int = DEFAULT_ALIVE_WINDOW_MS,
        path_exists: Callable[[str], bool] = os.path.exists,
        root: str = "",
        abs_exists: Callable[[str], bool] = os.path.exists,
        confine_paths: bool = False,
    ):
        self._store = store
        self._clock = clock
        self._ids = ids
        self._probe = probe
        self._window = alive_window_ms
        self._path_exists = path_exists  # a path relative to `root`
        self._root = root  # the folder relative paths are against
        self._abs_exists = abs_exists
        self._confine_paths = confine_paths  # refuse a registered path outside the root
        self._lock = threading.RLock()
        self._live: dict[str, _Live] = {}
        self._was_clean: dict[str, bool] = {}
        # the reason of the gap to write after the next accepted snapshot: `unknown` (unclean
        # start-up) or `rebound` (the file's history was changed by a bind)
        self._pending_gap: dict[str, str] = {}
        # counted notes about record files that are left alone
        self.counters = {"future_version": 0, "malformed": 0, "unreadable": 0}
        self._records: dict[str, dict[str, Any]] = {}
        for rec in store.load_all():
            if not isinstance(rec, dict) or any(k not in rec for k in _REQUIRED):
                self.counters["malformed"] += 1
            elif not isinstance(rec.get("version"), int) or rec["version"] > RECORD_VERSION:
                self.counters["future_version"] += 1  # never read, never rewritten
            else:
                self._records[rec["notebookId"]] = rec
        self.counters["unreadable"] = getattr(store, "unreadable", 0)

    # ---- identity ---------------------------------------------------------------------

    def register(self, reg: NotebookRegistration) -> NotebookStatus:
        if self._confine_paths:
            norm = os.path.normpath(reg.path)
            if os.path.isabs(reg.path) or norm == ".." or norm.startswith(".." + os.sep):
                raise ValueError("the path is outside the editor's root")
        with self._lock:
            now = self._clock.now_ms()
            rec, notices = self._identify(reg, now)
            rec["lastActiveMs"] = now  # in memory; saved with the next save that happens anyway, or at close
            nb = rec["notebookId"]
            self._was_clean[nb] = bool(rec.get("cleanClose", True))
            prior = self._live.get(nb)
            if not (prior and any(now - ts <= self._window for ts in prior.seen.values())):
                # nobody else is here: whether the last session ended cleanly is known only now,
                # before this register marks the record open
                if not rec.get("cleanClose", True):
                    self._pending_gap.setdefault(nb, "unknown")
                elif self._pending_gap.get(nb) == "unknown":
                    del self._pending_gap[nb]
            if reg.collaboration:
                return self._status(rec, reg.instanceId, active=False,
                                    reason="collaboration_not_supported", notices=notices,
                                    recording=False)
            live = self._live.setdefault(nb, _Live())
            live.seen[reg.instanceId] = now
            active, gained = self._claim(live, reg.instanceId, bool(reg.takeover), now)
            changed = False
            if active:
                live.aliases = dict(reg.cellAliases)
                if gained:
                    live.resync.add(reg.instanceId)
                if reg.setRecording is not None and reg.setRecording != rec["recording"]:
                    rec["recording"] = reg.setRecording
                    changed = True
            if rec.get("cleanClose", True):
                rec["cleanClose"] = False
                changed = True
            if changed:
                self._save(rec)
            return self._status(rec, reg.instanceId, active=active, notices=notices)

    def _identify(self, reg: NotebookRegistration, now: int) -> tuple[dict[str, Any], list[str]]:
        """(the record, notices)."""
        fp = fingerprint_dict(reg.fingerprint)
        for rec in self._here():
            if rec.get("path") == reg.path:
                if rec.get("pathMissing") or rec["fingerprint"] != fp or rec.get("cellIdsStable") != reg.cellIdsStable:
                    rec["pathMissing"] = False
                    rec["fingerprint"] = fp
                    rec["cellIdsStable"] = reg.cellIdsStable
                    self._save(rec)
                return rec, []
        here_file = self._abs(self._root, reg.path)
        for rec in self._records.values():  # the same file, seen from another root
            if rec.get("root") not in (None, self._root) and rec.get("path") \
                    and self._abs(rec["root"], rec["path"]) == here_file:
                self._rehome(rec, reg.path)
                rec["pathMissing"] = False
                rec["fingerprint"] = fp
                rec["cellIdsStable"] = reg.cellIdsStable
                self._save(rec)
                return rec, []
        renamed = self._renamed_from(reg.path)
        if renamed is not None:  # an open page that has not learned the new path yet
            return renamed, []
        moved = self._moved_from(reg.cellIdsStable, fp)
        if moved is not None:  # moved outside the editor: the old file is gone, the history holds nearly all its cells
            old = moved.get("path")
            if old:
                moved.setdefault("previousPaths", []).append(old)
            moved["path"] = reg.path
            moved["root"] = self._root
            moved["pathMissing"] = False
            moved["fingerprint"] = fp
            moved["cellIdsStable"] = reg.cellIdsStable
            self._save(moved)
            return moved, ["moved"]
        found = match_record(reg.cellIdsStable, fp, self._records.values(), self._gone)
        notices: list[str] = []
        if found is not None:
            if not self._gone(found):
                notices = ["copied"]
        rec = {
            "version": RECORD_VERSION,
            "notebookId": self._ids.new(),
            "recording": False,
            "path": reg.path,
            "root": self._root,
            "previousPaths": [],
            "pathMissing": False,
            "cellIdsStable": reg.cellIdsStable,
            "fingerprint": fp,
            "lastWrittenHash": None,
            "createdMs": now,
            "cleanClose": True,
        }
        self._records[rec["notebookId"]] = rec
        self._save(rec)
        return rec, notices

    def _current_ids(self, rec: dict[str, Any]) -> list[str]:
        """The history's current cell ids (the tip of every cell); the record's own list when the history has none."""
        if self._probe:
            now = self._probe.cell_revisions(rec["notebookId"])
            if now:
                return list(now)
        return list((rec.get("fingerprint") or {}).get("cellIds") or [])

    def _moved_from(self, stable: bool, fp: dict[str, Any]) -> Optional[dict[str, Any]]:
        """The record whose file is gone and whose history holds nearly all of this file's cells, or None."""
        best: Optional[tuple[tuple[float, int, str], dict[str, Any]]] = None
        for rec in self._records.values():
            if not self._gone(rec) or cell_share(stable, fp, rec) <= 0:
                continue
            share = held_share(fp.get("cellIds") or [], self._current_ids(rec)) if stable \
                else cell_share(stable, fp, rec)
            if share < CONFIDENT_SHARE:
                continue
            key = (share, -int(rec.get("createdMs", 0)), "".join(chr(0x10FFFF - ord(c)) for c in rec["notebookId"]))
            if best is None or key > best[0]:
                best = (key, rec)
        return best[1] if best else None

    def new_id(self) -> str:
        return self._ids.new()

    def adopt(self, path: str, notebook_id: str, nb: dict[str, Any], last_written_hash: str) -> None:
        """Record a notebook that Blaym itself placed (the demo) as cleanly closed and not recording,
        with the hash of the file as copied, so the watcher sees no outside change. A record that
        still has the path (its file is gone) gives it up as in `note_rename`, keeping its history."""
        with self._lock:
            for other in self._here():
                if other.get("path") == path:
                    other["path"] = None
                    other["pathMissing"] = True
                    other.setdefault("previousPaths", []).append(path)
                    self._save(other)
            rec = {
                "version": RECORD_VERSION, "notebookId": notebook_id, "recording": False, "path": path,
                "root": self._root, "previousPaths": [], "pathMissing": False, "cellIdsStable": cell_ids_stable(nb),
                "fingerprint": notebook_fingerprint(nb), "lastWrittenHash": last_written_hash,
                "createdMs": self._clock.now_ms(), "cleanClose": True,
            }
            self._records[notebook_id] = rec
            self._save(rec)

    # ---- binding a file to a history ----------------------------------------------------

    @property
    def root(self) -> str:
        return self._root

    def has(self, history_id: str) -> bool:
        with self._lock:
            return history_id in self._records

    def held(self, history_id: str) -> bool:
        """Whether the history holds a path whose file exists."""
        with self._lock:
            rec = self._records.get(history_id)
            return bool(rec and rec.get("path") and not self._gone(rec))

    def bind(self, notebook_id: str, history_id: str) -> bool:
        """Bind the file of record `notebook_id` to the history `history_id`: the target takes the
        file's root and path and the file's record detaches (kept, with its history). Returns
        whether a `rebound` gap is now pending, which is when the file's content differs from the
        target's last written one. Raises KeyError for an unknown id."""
        with self._lock:
            mine, target = self._records[notebook_id], self._records[history_id]
            path = mine["path"]
            file_hash = self._file_hash(path)
            self._detach(mine)
            if target.get("path") and target["path"] != path:
                target.setdefault("previousPaths", []).append(target["path"])
            target.update(path=path, root=self._root, pathMissing=False, version=RECORD_VERSION,
                          fingerprint=mine["fingerprint"], cellIdsStable=mine.get("cellIdsStable"),
                          recording=mine["recording"])
            rebound = file_hash is not None and file_hash != target.get("lastWrittenHash")
            if rebound:
                target["lastWrittenHash"] = file_hash
                self._pending_gap[history_id] = "rebound"
            self._save(target)
            return rebound

    def place(self, history_id: str, path: str, nb: dict[str, Any], written_hash: str) -> None:
        """Give the history's record a file Blaym has just written at `path` under the current root
        (an old path goes to `previousPaths`; a record that still has `path` gives it up as in `adopt`)."""
        with self._lock:
            for other in self._here():
                if other.get("path") == path and other["notebookId"] != history_id:
                    self._detach(other)
            rec = self._records[history_id]
            if rec.get("path") and rec["path"] != path:
                rec.setdefault("previousPaths", []).append(rec["path"])
            rec.update(path=path, root=self._root, pathMissing=False, version=RECORD_VERSION,
                       fingerprint=notebook_fingerprint(nb), cellIdsStable=cell_ids_stable(nb),
                       lastWrittenHash=written_hash)
            self._save(rec)

    def start_fresh(self, notebook_id: str) -> str:
        """Detach the file from its record and give it a new one (recording off) at the same root
        and path. Returns the new id."""
        with self._lock:
            old = self._records[notebook_id]
            now = self._clock.now_ms()
            rec = {
                "version": RECORD_VERSION, "notebookId": self._ids.new(), "recording": False,
                "path": old["path"], "root": self._root, "previousPaths": [], "pathMissing": False,
                "cellIdsStable": old.get("cellIdsStable"), "fingerprint": old["fingerprint"],
                "lastWrittenHash": None, "createdMs": now, "lastActiveMs": now, "cleanClose": True,
            }
            self._detach(old)
            self._records[rec["notebookId"]] = rec
            self._save(rec)
            return rec["notebookId"]

    def add_duplicate(self, new_id: str, source_id: str) -> None:
        """A record for an imported copy of history `source_id`: no path, recording off."""
        with self._lock:
            src = self._records[source_id]
            now = self._clock.now_ms()
            rec = {
                "version": RECORD_VERSION, "notebookId": new_id, "recording": False, "path": None,
                "root": self._root, "previousPaths": [], "pathMissing": True,
                "cellIdsStable": src.get("cellIdsStable"), "fingerprint": src["fingerprint"],
                "lastWrittenHash": None, "createdMs": now, "cleanClose": True,
                "duplicatedFrom": {"notebookId": source_id, "path": self._last_path(src), "atMs": now},
            }
            self._records[new_id] = rec
            self._save(rec)

    def _detach(self, rec: dict[str, Any]) -> None:
        """The record gives up its path (kept in `previousPaths`) and its page is told to register again."""
        if rec.get("path"):
            rec.setdefault("previousPaths", []).append(rec["path"])
        rec["path"] = None
        rec["pathMissing"] = True
        self._live.pop(rec["notebookId"], None)
        self._pending_gap.pop(rec["notebookId"], None)
        self._save(rec)

    def _file_hash(self, path: str) -> Optional[str]:
        """The content hash of the file at `path` under the root; None when it cannot be read."""
        try:
            with open(os.path.join(self._root, path), "rb") as f:
                return content_hash(parse_notebook(f.read()))
        except (OSError, NotebookParseError):
            return None

    # ---- the active instance ----------------------------------------------------------

    def _fresh(self, live: _Live, instance_id: Optional[str], now: int) -> bool:
        ts = live.seen.get(instance_id) if instance_id else None
        return ts is not None and now - ts <= self._window

    def _claim(self, live: _Live, instance_id: str, takeover: bool, now: int) -> tuple[bool, bool]:
        """(is active, took the notebook from another instance)."""
        holder = live.holder
        if holder == instance_id:
            return True, False
        if holder is None or takeover or not self._fresh(live, holder, now):
            live.holder = instance_id
            return True, holder is not None
        return False, False

    def status(self, notebook_id: str, instance_id: str) -> NotebookStatus:
        """The heartbeat."""
        with self._lock:
            rec = self._records.get(notebook_id)
            live = self._live.get(notebook_id)
            if rec is None or live is None or instance_id not in live.seen:
                return NotebookStatus(
                    apiVersion=1, notebookId=notebook_id, explorationId=notebook_id,
                    recording=bool(rec and rec["recording"]), active=False, needsRegister=True,
                    needsResync=False, runsOpen=0, openGaps=[], cellRevisions={}, notices=[],
                )
            now = self._clock.now_ms()
            live.seen[instance_id] = now
            active, gained = self._claim(live, instance_id, False, now)
            if gained:
                live.resync.add(instance_id)
            return self._status(rec, instance_id, active=active, notices=[])

    def close(self, notebook_id: str, instance_id: str) -> None:
        with self._lock:
            live = self._live.get(notebook_id)
            rec = self._records.get(notebook_id)
            if live is None or rec is None:
                return
            live.seen.pop(instance_id, None)
            live.resync.discard(instance_id)
            if live.holder == instance_id:
                live.holder = None
            if not live.seen:
                rec["cleanClose"] = True
                self._save(rec)

    def gate_ingest(self, instance_id: str, exploration_id: str) -> Literal["ok", "not_active_recorder"]:
        with self._lock:
            live = self._live.get(exploration_id)
            if live is not None and live.holder == instance_id:
                return "ok"
            return "not_active_recorder"

    def request_resync(self, notebook_id: str) -> None:
        """Ask the active instance for a fresh snapshot at its next heartbeat."""
        with self._lock:
            live = self._live.get(notebook_id)
            if live is not None and live.holder is not None:
                live.resync.add(live.holder)

    # ---- reads for other recording parts ----------------------------------------------

    def aliases(self, notebook_id: str) -> dict[str, str]:
        with self._lock:
            live = self._live.get(notebook_id)
            return dict(live.aliases) if live else {}

    def alias_for(self, notebook_id: str, model_cell_id: str) -> str:
        with self._lock:
            live = self._live.get(notebook_id)
            return live.aliases.get(model_cell_id, model_cell_id) if live else model_cell_id

    def is_alive(self, notebook_id: str) -> bool:
        with self._lock:
            live = self._live.get(notebook_id)
            now = self._clock.now_ms()
            return bool(live) and any(now - ts <= self._window for ts in live.seen.values())

    def pending_gap(self, notebook_id: str) -> Optional[str]:
        """The reason of the gap still to write after the next accepted snapshot, if any:
        `unknown` once per session start when the previous session did not close cleanly, `rebound`
        after a bind that changed the file's content."""
        with self._lock:
            return self._pending_gap.get(notebook_id)

    def gap_written(self, notebook_id: str) -> None:
        with self._lock:
            self._pending_gap.pop(notebook_id, None)

    def startup_unclean(self, notebook_id: str) -> bool:
        """True once per session start when the previous session did not close cleanly."""
        return self.pending_gap(notebook_id) == "unknown"

    def startup_gap_written(self, notebook_id: str) -> None:
        self.gap_written(notebook_id)

    def was_clean_close(self, notebook_id: str) -> bool:
        """Whether the notebook's last session ended cleanly, as seen at its latest register."""
        with self._lock:
            return self._was_clean.get(notebook_id, True)

    def recording(self, notebook_id: str) -> bool:
        with self._lock:
            rec = self._records.get(notebook_id)
            return bool(rec and rec["recording"])

    def notebook_id_for_path(self, path: str) -> Optional[str]:
        with self._lock:
            for rec in self._here():
                if rec.get("path") == path:
                    return rec["notebookId"]
            renamed = self._renamed_from(path)
            return renamed["notebookId"] if renamed else None

    def _renamed_from(self, path: str) -> Optional[dict[str, Any]]:
        """The record that last left `path`, while nothing is there: editors learn of a rename
        late, and their old path must not start a second history."""
        if self._path_exists(path):
            return None
        return next((r for r in self._here()
                     if r.get("path") and (r.get("previousPaths") or [None])[-1] == path), None)

    # ---- file events ------------------------------------------------------------------

    def watched(self) -> list[tuple[str, str, Optional[str]]]:
        """(notebook id, path, hash of the last content known to be in the file) of every
        recorded notebook whose file is there. Read by the file watcher."""
        with self._lock:
            return [(r["notebookId"], r["path"], r.get("lastWrittenHash")) for r in self._here()
                    if r.get("recording") and r.get("path") and not r.get("pathMissing")]

    def note_save(self, path: str, content_hash: str) -> None:
        with self._lock:
            for rec in self._here():
                if rec.get("path") == path and rec.get("lastWrittenHash") != content_hash:
                    rec["lastWrittenHash"] = content_hash
                    self._save(rec)

    def note_rename(self, old: str, new: str) -> list[tuple[str, str, str]]:
        """A file or folder was renamed. Moves every record at `old` or under it and returns
        (notebook id, old path, new path) for each."""
        with self._lock:
            moves = []
            for rec in self._here():
                path = rec.get("path")
                if path and (path == old or path.startswith(old + "/")):
                    moves.append((rec, path, new + path[len(old):]))
            movers = [m[0]["notebookId"] for m in moves]
            for mover, before, after in moves:
                for other in self._here():
                    if other["notebookId"] not in movers and other.get("path") == after:  # overwritten
                        other["path"] = None
                        other["pathMissing"] = True
                        other.setdefault("previousPaths", []).append(after)
                        self._save(other)
                mover["path"] = after
                mover["pathMissing"] = False
                mover.setdefault("previousPaths", []).append(before)
                self._save(mover)
            return [(m["notebookId"], before, after) for m, before, after in moves]

    def scan(self, paths_exist: Callable[[str], bool]) -> list[str]:
        """Mark records whose file is gone (and unmark those that came back). Keeps every record.
        Returns the ids of the records now marked missing."""
        with self._lock:
            missing: list[str] = []
            for rec in self._records.values():
                path = rec.get("path")
                if rec.get("root") != self._root:
                    # not seen from here: found under this root it is re-homed; else left alone
                    here_path = self._under_root(rec, paths_exist) if path else None
                    if here_path is None:
                        continue
                    self._rehome(rec, here_path)
                    path = here_path
                gone = not path or not paths_exist(path)
                if gone:
                    missing.append(rec["notebookId"])
                if bool(rec.get("pathMissing")) != gone:
                    rec["pathMissing"] = gone
                    self._save(rec)
            return missing

    # ---- helpers ----------------------------------------------------------------------

    def _here(self) -> list[dict[str, Any]]:
        """The records whose paths are relative to the current root."""
        return [r for r in self._records.values() if r.get("root") == self._root]

    @staticmethod
    def _abs(root: str, path: str) -> str:
        return os.path.normpath(os.path.join(root, path))

    def _gone(self, rec: dict[str, Any]) -> bool:
        """Whether the record's file is missing under its own root. A record with no root yet is
        never gone, so a content match against it is a copy, never a move."""
        path, root = rec.get("path"), rec.get("root")
        if not path:
            return True
        if root is None:
            return False
        if root == self._root:
            return not self._path_exists(path)
        return not self._abs_exists(self._abs(root, path))

    @staticmethod
    def _last_path(rec: dict[str, Any]) -> Optional[str]:
        return rec.get("path") or (rec.get("previousPaths") or [None])[-1]

    def candidates(self, notebook_id: str, include_all: bool) -> list[dict[str, Any]]:
        """The other histories, here or elsewhere, that share at least `CONFIDENT_SHARE` of this notebook's cells (all with
        `include_all`), best first. Raises KeyError for an unknown notebook."""
        with self._lock:
            me = self._records[notebook_id]
            out = []
            for rec in self._records.values():
                share = cell_share(bool(me.get("cellIdsStable")), me["fingerprint"], rec)
                if share > 0 and me.get("cellIdsStable"):
                    share = held_share(me["fingerprint"].get("cellIds") or [], self._current_ids(rec))
                if rec["notebookId"] == notebook_id or (share < CONFIDENT_SHARE and not include_all):
                    continue
                last = self._last_path(rec)
                out.append({"notebookId": rec["notebookId"], "lastPath": last,
                            "exists": bool(last) and not self._gone({**rec, "path": last}),
                            "held": bool(rec.get("path")) and not self._gone(rec),
                            "lastActiveMs": rec.get("lastActiveMs"), "sharedCells": share})
            out.sort(key=lambda c: (c["sharedCells"], c["lastActiveMs"] or 0), reverse=True)
            return out

    def _under_root(self, rec: dict[str, Any], paths_exist: Callable[[str], bool]) -> Optional[str]:
        """The path relative to the current root of a record's file, when it lies under it and exists."""
        path, root = rec["path"], rec.get("root")
        if root is None:  # not yet found anywhere: only a file at this path under this root counts
            return path if paths_exist(path) else None
        if not self._root:
            return None
        prefix = self._root.rstrip(os.sep) + os.sep
        file = self._abs(root, path)
        here = file[len(prefix):] if file.startswith(prefix) else None
        return here if here and paths_exist(here) else None

    def _rehome(self, rec: dict[str, Any], path: str) -> None:
        rec["root"], rec["path"], rec["version"] = self._root, path, RECORD_VERSION

    def _save(self, rec: dict[str, Any]) -> None:
        self._store.save(rec)

    def _status(
        self,
        rec: dict[str, Any],
        instance_id: str,
        *,
        active: bool,
        notices: list[str],
        reason: Optional[str] = None,
        recording: Optional[bool] = None,
    ) -> NotebookStatus:
        nb = rec["notebookId"]
        live = self._live.get(nb)
        holder = live.holder if live else None
        if not active and reason is None:
            reason = "other_recorder_active"
        needs_resync = False
        if active and live is not None and instance_id in live.resync:
            live.resync.discard(instance_id)
            needs_resync = True
        probe = self._probe
        return NotebookStatus(
            apiVersion=1,
            notebookId=nb,
            explorationId=nb,
            recording=rec["recording"] if recording is None else recording,
            active=active,
            holderInstanceId=holder if not active and holder else None,
            reason=reason if not active else None,
            needsRegister=False,
            needsResync=needs_resync,
            runsOpen=probe.runs_open(nb) if probe else 0,
            openGaps=list(probe.open_gaps(nb)) if probe else [],
            cellRevisions=dict(probe.cell_revisions(nb)) if probe else {},
            notices=[NotebookNotice(code=c) for c in notices],  # type: ignore[arg-type]
        )

