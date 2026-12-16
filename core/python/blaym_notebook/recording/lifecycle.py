"""A notebook's life with Blaym, as the editor's host asks for it: register, rename, and the
demo (copied, its history imported, adopted as a notebook that starts with recording off)."""

from __future__ import annotations

import json
import os
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from blaym_notebook_types import (
    BindHistoryBound,
    BindHistoryRefused,
    ExportNotebookDone,
    ExportNotebookRefused,
    ExportNotebookRequest,
    HistoryCandidate,
    ListHistoryCandidatesResponse,
    NotebookRegistration,
    NotebookStatus,
    OpenDemoOpened,
    OpenDemoRefused,
    StartFreshRefused,
    StartFreshStarted,
)

from blaym_notebook.recording.outside import NotebookParseError, content_hash, parse_notebook

from .ports import Clock, HistoryImporter, Ids
from .registry import Registry
from .renames import record_rename
from .runs import WriteSink

DEMO_FOLDER = "blaym-demo"
DEMO_NOTEBOOK = "blaym_demo.ipynb"
DEMO_FILES = (DEMO_NOTEBOOK, "sentimentdataset.csv")


@dataclass(frozen=True)
class DemoFiles:
    """Where the demo is copied from (`bundle`: history.json, blobs/ and the two files) and the
    folder it is copied under (the editor's root, which relative notebook paths are against)."""

    bundle: Path
    root: Path


def register(registry: Registry, reg: NotebookRegistration) -> NotebookStatus:
    return registry.register(reg)


def list_candidates(registry: Registry, event_count: Callable[[str], int], notebook_id: str,
                    include_all: bool) -> ListHistoryCandidatesResponse:
    """The other histories this notebook could be bound to, ranked (`KeyError`: an unknown notebook)."""
    counted = [(c, event_count(c["notebookId"])) for c in registry.candidates(notebook_id, include_all)]
    return ListHistoryCandidatesResponse(apiVersion=1, candidates=[
        HistoryCandidate(eventCount=n, **c) for c, n in counted if n > 0])  # a history with no events is not listed


def bind(registry: Registry, service: HistoryImporter, cred: Any, notebook_id: str, instance_id: str,
         history_id: str, mode: str) -> BindHistoryBound | BindHistoryRefused:
    """Bind this notebook's file to another history (one file, one history), or to a copy of it
    (`duplicate`). The page's next register finds the bound history and sends its snapshot; when the
    file differs from what that history last wrote, a `rebound` gap follows it. A failed copy
    (`BundleError`, `ImportFailed`) is raised for the caller to answer."""
    if registry.gate_ingest(instance_id, notebook_id) != "ok":
        return BindHistoryRefused(status="refused", reason="not_active_recorder")
    if not registry.has(history_id):
        return BindHistoryRefused(status="refused", reason="unknown_history")
    if mode == "bind":
        if history_id == notebook_id:
            return BindHistoryBound(status="bound", notebookId=notebook_id, snapshotWritten=False)
        if registry.held(history_id):
            return BindHistoryRefused(status="refused", reason="held")
        target = history_id
    else:
        target = registry.new_id()
        service.duplicate_history(cred, history_id, target)
        registry.add_duplicate(target, history_id)
    rebound = registry.bind(notebook_id, target)
    return BindHistoryBound(status="bound", notebookId=target, snapshotWritten=rebound)


def start_fresh(registry: Registry, notebook_id: str, instance_id: str) -> StartFreshStarted | StartFreshRefused:
    """Leave the file's history and start a new one for it (recording off)."""
    if registry.gate_ingest(instance_id, notebook_id) != "ok":
        return StartFreshRefused(status="refused", reason="not_active_recorder")
    return StartFreshStarted(status="started", notebookId=registry.start_fresh(notebook_id))


def rename(registry: Registry, sink: WriteSink, clock: Clock, ids: Ids, old: str, new: str,
           *, editor: str, origin_id: str) -> list[tuple[str, str, str]]:
    return record_rename(registry, sink, clock, ids, old, new, editor=editor, origin_id=origin_id)


def open_demo(registry: Registry, service: HistoryImporter, cred: Any, demo: DemoFiles,
              new_id: str) -> OpenDemoOpened | OpenDemoRefused:
    """Copy the demo files under `blaym-demo/`, import the bundled history and adopt the copy
    (recording off; the page switches it on). Opening it again only answers `opened` (`created: false`)."""
    rel = f"{DEMO_FOLDER}/{DEMO_NOTEBOOK}"
    folder = demo.root / DEMO_FOLDER
    known = registry.notebook_id_for_path(rel)
    if known is not None and (folder / DEMO_NOTEBOOK).exists():
        return OpenDemoOpened(status="opened", path=rel, notebookId=known, created=False)
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
        return OpenDemoRefused(status="refused", reason="folder_not_empty")
    made_folder = not folder.exists()
    copied: list[Path] = []
    try:
        folder.mkdir(parents=True, exist_ok=True)
        for name in DEMO_FILES:
            copied.append(folder / name)  # the folder was empty, so whatever lands here is ours
            shutil.copyfile(demo.bundle / name, folder / name)
        nb = parse_notebook((folder / DEMO_NOTEBOOK).read_bytes())
        service.import_history(cred, demo.bundle, new_id)
        registry.adopt(rel, new_id, nb, content_hash(nb))
    except BaseException as exc:
        for path in copied:  # only what this call put there
            path.unlink(missing_ok=True)
        if made_folder:
            try:
                folder.rmdir()
            except OSError:
                pass
        if isinstance(exc, (NotebookParseError, OSError)):
            return OpenDemoRefused(status="refused", reason="import_failed")
        raise
    return OpenDemoOpened(status="opened", path=rel, notebookId=new_id, created=True)


def export(registry: Registry, service: HistoryImporter, cred: Any, req: ExportNotebookRequest) -> ExportNotebookDone | ExportNotebookRefused:
    """Write a history's notebook at a point as a file under the editor's root. `restore` keeps the
    cell ids and gives the history's record the file; `copy` gives every cell a new id and
    leaves the file unbound. Raises `ValueError` for a path outside the root."""
    root = os.path.realpath(registry.root)
    named = os.path.join(root, req.path)
    target = os.path.realpath(named)  # through links, so a link cannot lead out
    if not req.path or os.path.isabs(req.path) or not target.startswith(root + os.sep):
        raise ValueError("the path is outside the editor's root")
    if os.path.lexists(named) or os.path.lexists(target):  # a dangling link counts: writing would go through it
        return ExportNotebookRefused(status="refused", reason="path_exists")
    if not registry.has(req.explorationId):
        return ExportNotebookRefused(status="refused", reason="unknown_history")
    restore = req.kind.value == "restore"
    if restore and registry.held(req.explorationId):
        return ExportNotebookRefused(status="refused", reason="held")
    try:
        nb = service.notebook_at(cred, req.explorationId, req.branchId, req.tick)
    except LookupError:
        return ExportNotebookRefused(status="refused", reason="unknown_history")
    if not restore:
        for cell in nb["cells"]:
            cell["id"] = str(uuid.uuid4())
    data = (json.dumps(nb, indent=1, ensure_ascii=False) + "\n").encode("utf-8")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "xb") as f:
        f.write(data)
    if restore:
        written = parse_notebook(data)
        registry.place(req.explorationId, req.path, written, content_hash(written))
    return ExportNotebookDone(status="exported", path=req.path, notebookId=req.explorationId if restore else None)
