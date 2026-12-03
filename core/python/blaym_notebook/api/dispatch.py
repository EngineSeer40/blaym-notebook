"""`handle`: one request in, one answer out. No web framework, no logging of bodies."""

from __future__ import annotations

import hashlib
import json
import shutil
import time
from importlib import resources
from pathlib import Path
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping
from urllib.parse import unquote

from blaym_notebook_types import (
    CreateBranchRequest,
    EventsBetweenRequest,
    EventsSinceRequest,
    GoKernelState,
    GetBlobRequest,
    IngestRefused,
    IngestRequest,
    IngestResponse,
    NotebookRegistration,
    NotebookRenameRequest,
    NotebookSaveNotice,
    OpenDemoOpened,
    OpenDemoRefused,
    OpenDemoRequest,
    OutlineRequest,
    PrepareOutputsRequest,
    PrepareOutputsResponse,
    RenameBranchRequest,
    ResolveCellRevisionRequest,
    SearchRequest,
    SetActiveBranchRequest,
    StateAtRequest,
    TimelineIndexRequest,
)

from blaym_notebook.ports.blobs import BlobCorrupt, BlobNotFound
from blaym_notebook.recording.edges import startup_gap
from blaym_notebook.recording.outputs import OutputLimits, item_from_output
from blaym_notebook.recording.outside import NotebookParseError, content_hash, parse_notebook
from blaym_notebook.recording.ports import Clock, Ids, SaveNotices
from blaym_notebook.recording.registry import Registry
from blaym_notebook.recording.renames import record_rename
from blaym_notebook.recording.runs import WriteSink
from blaym_notebook.service.auth import Unauthorized
from blaym_notebook.service.core import ImportFailed, Service, ServiceBusy, UnknownHistory

from . import codec
from .errors import ApiError, BadRequest
from .routes import match

JSON = "application/json"
CHUNK = 1 << 20
RETRY_AFTER_S = "1"


@dataclass(frozen=True)
class ApiRequest:
    """`path` is relative to the API base (`/ingest`); `query` and `headers` are plain dicts
    (header names lower case); `body` is bytes, or chunks for a streamed upload."""

    method: str
    path: str
    query: Mapping[str, str] = field(default_factory=dict)
    headers: Mapping[str, str] = field(default_factory=dict)
    body: bytes | Iterable[bytes] = b""


@dataclass(frozen=True)
class ApiResponse:
    status: int
    body: bytes = b""
    headers: Mapping[str, str] = field(default_factory=dict)


DEMO_FOLDER = "blaym-demo"
DEMO_NOTEBOOK = "blaym_demo.ipynb"
DEMO_FILES = (DEMO_NOTEBOOK, "sentimentdataset.csv")


@dataclass(frozen=True)
class DemoFiles:
    """Where the demo is copied from (`bundle`: history.json, blobs/ and the two files) and the
    folder it is copied under (the editor's root, which relative notebook paths are against)."""

    bundle: Path
    root: Path


@dataclass(frozen=True)
class About:
    """What the host says about itself in `info`: the editor package's version (None when unknown)
    and the state of the optional Go kernel wrapper."""

    version: str | None = None
    go_kernel: GoKernelState | None = None


def go_kernel_state(platform: str, machine: str, wrapper_ready: bool) -> GoKernelState:
    """`linux_only` off Linux x86_64; else `on` when the wrapper is installed and its binary runs, else `off`."""
    if platform != "linux" or machine != "x86_64":
        return GoKernelState.linux_only
    return GoKernelState.on if wrapper_ready else GoKernelState.off


@dataclass
class Recording:
    """What the dispatcher serves: the service and the notebook registry (and the output limits
    `prepare_outputs` builds items with)."""

    service: Service
    registry: Registry
    output_limits: OutputLimits = field(default_factory=OutputLimits)
    # Optional parts for an editor with no contents hooks of its own (the Jupyter host leaves them unset):
    # the rename route needs `sink`, `clock` and `ids`; the save route needs `files`.
    sink: WriteSink | None = None
    clock: Clock | None = None
    ids: Ids | None = None
    files: SaveNotices | None = None
    editor: str | None = None  # the editor the host records renames as
    demo: DemoFiles | None = None  # the open_demo route needs it; without it the route answers not_supported_here
    about: About | None = None  # adds `version` and `goKernel` to `info`; without it they are left out


def _json(status: int, value: Any, headers: Mapping[str, str] | None = None) -> ApiResponse:
    return ApiResponse(status, codec.dump(value), {"Content-Type": JSON, **(headers or {})})


def _error(exc: ApiError) -> ApiResponse:
    return _json(exc.status, {"error": exc.message, **exc.extra}, exc.headers)


MAX_JSON_BODY_BYTES = 64 * 1024 * 1024  # every route but blob upload


def handle(request: ApiRequest, credential: Any, recording: Recording) -> ApiResponse:
    """Never raises for a bad request, a bad credential, an unknown history or a busy store."""
    try:
        route, params, allowed = match(request.method.upper(), request.path)
        if route is None:
            if allowed:
                raise ApiError(405, "method not allowed", {"Allow": ", ".join(allowed)})
            raise ApiError(404, "no such route")
        if route.name != "put_blob" and isinstance(request.body, (bytes, bytearray)) \
                and len(request.body) > MAX_JSON_BODY_BYTES:
            raise ApiError(413, "the request body is too large")
        recording.service.info(credential)  # the sign-in check, before any route (registry routes never reach the service)
        return _HANDLERS[route.name](request, params, credential, recording)
    except ApiError as exc:
        return _error(exc)
    except Unauthorized:
        return _json(401, {"error": "not signed in"})
    except UnknownHistory:
        return _json(404, {"error": "unknown history or branch"})
    except BlobNotFound:
        return _json(404, {"error": "not found"})
    except BlobCorrupt:
        return _json(500, {"error": "the stored blob is damaged"})
    except ServiceBusy as busy:
        outcomes = [o.model_dump(mode="json", exclude_none=True) for o in (busy.outcomes or [])]
        return _json(503, {"error": "the store is busy", "outcomes": outcomes}, {"Retry-After": RETRY_AFTER_S})


# -- routes ----------------------------------------------------------------------------------


def _ingest(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    body = codec.parse(IngestRequest, req.body)
    if rec.registry.gate_ingest(body.instanceId, body.explorationId) != "ok":
        detail = "another recorder instance is active for this notebook"
        refused = [IngestRefused(status="refused", eventId=str(ev.root.eventId), reason="not_active_recorder",
                                 detail=detail) for ev in body.events]
        return _json(200, IngestResponse(apiVersion=1, outcomes=refused))
    response = rec.service.ingest(cred, body)
    _startup_gap(cred, body, response, rec)
    return _json(200, response)


def _startup_gap(cred, body: IngestRequest, response, rec: Recording) -> None:
    """O7: after the first snapshot of a session whose predecessor did not close cleanly, one closed
    gap (source `browser`) says edits may have been lost. Never on a clean reopen."""
    nb = body.explorationId
    if not rec.registry.startup_unclean(nb):
        return
    taken = [o.root.status == "accepted" and ev.root.type == "notebook_snapshot"
             for ev, o in zip(body.events, response.outcomes)]
    if not any(taken):
        return
    events = startup_gap(nb, at_ms=int(time.time() * 1000), editor=body.editor, origin_id=body.instanceId)
    gap = IngestRequest.model_validate({
        "explorationId": nb, "editor": body.editor, "instanceId": body.instanceId,
        **({"targetBranchId": body.targetBranchId} if body.targetBranchId else {}), "events": events})
    rec.service.ingest(cred, gap)
    rec.registry.startup_gap_written(nb)  # only after the gap is in: a ServiceBusy keeps the flag


def _put_blob(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    data = req.body
    if isinstance(data, (bytes, bytearray)):
        view = memoryview(bytes(data))
        data = (bytes(view[i:i + CHUNK]) for i in range(0, len(view), CHUNK))
    try:
        return _json(200, rec.service.put_blob(cred, params["explorationId"], data))
    except ValueError:
        raise BadRequest("explorationId: not a valid history id") from None


def _prepare_outputs(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    body = codec.parse(PrepareOutputsRequest, req.body)
    items = []
    for index, output in enumerate(body.outputs):
        try:
            prepared = item_from_output(output, rec.output_limits)
        except ValueError:
            raise BadRequest(f"outputs.{index}: not a notebook output") from None
        item = prepared.item
        if prepared.blob is not None:
            stored = rec.service.put_blob(cred, body.explorationId, prepared.blob)
            item = item.model_copy(update={"contentHash": stored.contentHash})
        items.append(item)
    return _json(200, PrepareOutputsResponse(apiVersion=1, items=items))


def _resolve(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    body = codec.parse(ResolveCellRevisionRequest, req.body)
    return _json(200, rec.service.resolve_cell_revision(cred, body))


def _register(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    return _json(200, rec.registry.register(codec.parse(NotebookRegistration, req.body)))


def _status(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    return _json(200, rec.registry.status(params["notebookId"], codec.str_param(req.query, "instanceId")))


def _close(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    try:
        data = json.loads(codec.body_bytes(req.body))
    except (ValueError, RecursionError):
        raise BadRequest("the body is not valid JSON") from None
    for key in ("notebookId", "instanceId"):
        if not isinstance(data, dict) or not isinstance(data.get(key), str) or not data[key]:
            raise BadRequest(f"{key}: required string")
    rec.registry.close(data["notebookId"], data["instanceId"])
    return ApiResponse(204)


def _only_active(rec: Recording, notebook_id: str, instance_id: str) -> None:
    if rec.registry.gate_ingest(instance_id, notebook_id) != "ok":
        raise ApiError(409, "another recorder instance is active for this notebook")


def _rename(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    body = codec.parse(NotebookRenameRequest, req.body)
    if rec.sink is None or rec.clock is None or rec.ids is None or rec.editor is None:
        raise ApiError(404, "not_supported_here")
    _only_active(rec, body.notebookId, body.instanceId)
    record_rename(rec.registry, rec.sink, rec.clock, rec.ids, body.oldPath, body.newPath,
                  editor=rec.editor, origin_id=body.instanceId)
    return _json(200, rec.registry.status(body.notebookId, body.instanceId))


def _save(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    body = codec.parse(NotebookSaveNotice, req.body)
    if rec.files is None:
        raise ApiError(404, "not_supported_here")
    _only_active(rec, body.notebookId, body.instanceId)
    (rec.files.save_started if body.phase.value == "started" else rec.files.save_finished)(body.path)
    return ApiResponse(204)


def _open_demo(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    """Copy the demo files under `blaym-demo/`, import the bundled history and adopt the copy as a
    recording notebook. Opening it again only answers `opened` (`created: false`)."""
    codec.parse(OpenDemoRequest, req.body)
    if rec.demo is None:
        return _json(200, OpenDemoRefused(status="refused", reason="not_supported_here"))
    rel = f"{DEMO_FOLDER}/{DEMO_NOTEBOOK}"
    folder = rec.demo.root / DEMO_FOLDER
    known = rec.registry.notebook_id_for_path(rel)
    if known is not None and (folder / DEMO_NOTEBOOK).exists():
        return _json(200, OpenDemoOpened(status="opened", path=rel, notebookId=known, created=False))
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
        return _json(200, OpenDemoRefused(status="refused", reason="folder_not_empty"))
    made_folder = not folder.exists()
    copied: list[Path] = []
    try:
        folder.mkdir(parents=True, exist_ok=True)
        for name in DEMO_FILES:
            copied.append(folder / name)  # the folder was empty, so whatever lands here is ours
            shutil.copyfile(rec.demo.bundle / name, folder / name)
        nb = parse_notebook((folder / DEMO_NOTEBOOK).read_bytes())
        notebook_id = rec.ids.new() if rec.ids is not None else rec.registry.new_id()
        rec.service.import_history(cred, rec.demo.bundle, notebook_id)
        ids = [c.get("id") for c in nb["cells"]]
        stable = (nb.get("nbformat") == 4 and (nb.get("nbformat_minor") or 0) >= 5
                  and all(isinstance(i, str) and i for i in ids) and len(set(ids)) == len(ids))
        source = "\0".join(c["source"] if isinstance(c.get("source"), str) else "".join(c.get("source") or [])
                           for c in nb["cells"])
        fingerprint = {"nbformat": f"{nb.get('nbformat')}.{nb.get('nbformat_minor', 0)}",
                       "sourceHash": hashlib.sha256(source.encode("utf-8")).hexdigest()}
        if stable:
            fingerprint["cellIds"] = ids
        rec.registry.adopt(rel, notebook_id, stable, fingerprint, content_hash(nb))
    except BaseException as exc:
        for path in copied:  # only what this call put there
            path.unlink(missing_ok=True)
        if made_folder:
            try:
                folder.rmdir()
            except OSError:
                pass
        if isinstance(exc, (ImportFailed, NotebookParseError, OSError)):
            return _json(200, OpenDemoRefused(status="refused", reason="import_failed"))
        raise
    return _json(200, OpenDemoOpened(status="opened", path=rel, notebookId=notebook_id, created=True))


def _info(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    info = rec.service.info(cred)
    if rec.about is not None:
        info = info.model_copy(update={"version": rec.about.version, "goKernel": rec.about.go_kernel})
    return _json(200, info)


def _state(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    request = codec.from_mapping(StateAtRequest, {
        "explorationId": codec.str_param(req.query, "explorationId"),
        "branchId": codec.str_param(req.query, "branchId"),
        "tick": codec.int_param(req.query, "tick")})
    return _json(200, rec.service.state_at(cred, request))


def _outline(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    request = codec.from_mapping(OutlineRequest, {"explorationId": codec.str_param(req.query, "explorationId")})
    outline = rec.service.outline(cred, request)
    if outline is None:
        raise UnknownHistory("this history does not exist")
    return _json(200, outline)


def _events_since(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    request = codec.from_mapping(EventsSinceRequest, {
        "explorationId": codec.str_param(req.query, "explorationId"),
        "branchId": codec.str_param(req.query, "branchId"),
        "afterTick": codec.int_param(req.query, "afterTick")})
    return _json(200, rec.service.events_since(cred, request))


def _optional_ints(req: ApiRequest, *names: str) -> dict[str, int]:
    return {n: codec.int_param(req.query, n) for n in names if req.query.get(n)}


def _timeline(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    request = codec.from_mapping(TimelineIndexRequest, {
        "explorationId": codec.str_param(req.query, "explorationId"),
        "branchId": codec.str_param(req.query, "branchId"),
        **_optional_ints(req, "fromTick", "toTick", "limit")})
    return _json(200, rec.service.timeline_index(cred, request))


def _events_between(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    request = codec.from_mapping(EventsBetweenRequest, {
        "explorationId": codec.str_param(req.query, "explorationId"),
        "branchId": codec.str_param(req.query, "branchId"),
        "fromTick": codec.int_param(req.query, "fromTick"),
        "toTick": codec.int_param(req.query, "toTick"),
        **_optional_ints(req, "maxEvents")})
    return _json(200, rec.service.events_between(cred, request))


def _search(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    data: dict[str, Any] = {"explorationId": codec.str_param(req.query, "explorationId"),
                            "query": codec.str_param(req.query, "query")}
    if req.query.get("kinds"):
        data["kinds"] = req.query["kinds"].split(",")
    if req.query.get("limit"):
        data["limit"] = codec.int_param(req.query, "limit")
    return _json(200, rec.service.search(cred, codec.from_mapping(SearchRequest, data)))


def _create_branch(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    """A refusal is the service's answer (status 200), not an HTTP error."""
    return _json(200, rec.service.create_branch(cred, codec.parse(CreateBranchRequest, req.body)))


def _rename_branch(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    return _json(200, rec.service.rename_branch(cred, codec.parse(RenameBranchRequest, req.body)))


def _set_active_branch(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    return _json(200, rec.service.set_active_branch(cred, codec.parse(SetActiveBranchRequest, req.body)))


def _get_blob(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    request = codec.from_mapping(GetBlobRequest, params)
    try:
        data = rec.service.get_blob(cred, request)
    except ValueError:
        raise BadRequest("explorationId or contentHash: not valid") from None
    return ApiResponse(200, data, {"Content-Type": "application/octet-stream"})


def _stream(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    raise ApiError(501, "the stream is served by the host, not as a JSON answer")


_VIEWER_FILES = ("index.html", "viewer.js", "viewer.css")
_CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
                  ".json": "application/json", ".woff2": "font/woff2"}
_VIEWER_CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; "
               "connect-src 'self'; frame-ancestors 'self'")


def _viewer_asset(req: ApiRequest, params, cred, rec: Recording) -> ApiResponse:
    """A built page file by name: only allow-listed names (the fixed three, plus any the build lists
    in `manifest.json`), so no path reaches the disk. The page holds no secret; the sign-in check
    in `handle` still runs, as for every route."""
    folder = resources.files("blaym_notebook").joinpath("viewer_static")
    name = unquote(params["name"])
    allowed = set(_VIEWER_FILES)
    manifest = folder.joinpath("manifest.json")
    if manifest.is_file():
        try:
            listed = json.loads(manifest.read_bytes())
            allowed.update(n for n in listed if isinstance(n, str))
        except (ValueError, TypeError):
            pass
    ext = "." + name.rsplit(".", 1)[-1] if "." in name else ""
    if name not in allowed or "/" in name or "\\" in name or ext not in _CONTENT_TYPES \
            or not folder.joinpath(name).is_file():
        raise ApiError(404, "no such file")
    headers = {"Content-Type": _CONTENT_TYPES[ext], "Cache-Control": "no-cache",
               "X-Content-Type-Options": "nosniff"}
    if name == "index.html":
        headers["Content-Security-Policy"] = _VIEWER_CSP
    return ApiResponse(200, folder.joinpath(name).read_bytes(), headers)


_HANDLERS: dict[str, Callable[..., ApiResponse]] = {
    "ingest": _ingest, "put_blob": _put_blob, "prepare_outputs": _prepare_outputs,
    "resolve_cell_revision": _resolve, "register": _register, "status": _status, "close": _close,
    "rename": _rename, "save": _save, "open_demo": _open_demo,
    "info": _info, "state": _state, "outline": _outline, "events_since": _events_since,
    "timeline": _timeline, "events_between": _events_between,
    "search": _search, "create_branch": _create_branch, "set_active_branch": _set_active_branch,
    "rename_branch": _rename_branch,
    "get_blob": _get_blob, "stream": _stream,
    "viewer_asset": _viewer_asset,
}
