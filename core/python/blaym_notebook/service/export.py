"""A rebuilt notebook as an nbformat document, for export. The rules mirror the viewer's
switch (`jupyter/src/adapters/jupyterlab/switch.ts`: `nbCell`, `output`, `placeholderOutput`):
per code cell the latest run's count and the last output group with items; each item from its
blob when it is not inline, else its preview as plain text."""

from __future__ import annotations

import json
from typing import Any

from blaym_notebook_types import GetBlobRequest, StateAtRequest

TRUNCATED_LINE = "… (output truncated by Blaym)"


def notebook_at(service: Any, credential: Any, exploration_id: str, branch_id: str, tick: int) -> dict[str, Any]:
    """The notebook of a branch at a tick. Raises `LookupError` when the state cannot be rebuilt."""
    result = service.state_at(credential, StateAtRequest(explorationId=exploration_id, branchId=branch_id, tick=tick))
    result = getattr(result, "root", result)
    if result.status != "ok":
        raise LookupError("the state cannot be rebuilt")
    state = result.state
    return {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": state.notebook.metadata,
        "cells": [_cell(service, credential, exploration_id, c, state.runs) for c in state.notebook.cells],
    }


def _cell(service: Any, cred: Any, exploration_id: str, c: Any, runs: list) -> dict[str, Any]:
    base = {"id": c.cellId, "cell_type": c.cellType.value, "source": c.code, "metadata": c.metadata}
    if c.cellType.value != "code":
        return base
    latest = None
    for r in runs:
        if r.cellId == c.cellId and (latest is None or r.startedTick >= latest.startedTick):
            latest = r
    count = latest.runCount if latest is not None and latest.runCount is not None else c.runCount
    group = next((g for g in reversed(c.outputs) if g.items), None)
    outputs = [_output(service, cred, exploration_id, item, count) for item in (group.items if group else [])]
    return {**base, "outputs": outputs, "execution_count": count}


def _output(service: Any, cred: Any, exploration_id: str, item: Any, count: int | None) -> dict[str, Any]:
    inline = item.sizeBytes == len(item.preview.encode("utf-8"))
    if not inline and not item.truncated:
        try:
            full = json.loads(service.get_blob(cred, GetBlobRequest(explorationId=exploration_id, contentHash=item.contentHash)))
            if isinstance(full, dict) and isinstance(full.get("output_type"), str):
                if full["output_type"] == "execute_result" and full.get("execution_count") is None:
                    full["execution_count"] = count
                return full
        except Exception:  # a blob that cannot be read: fall through to the preview
            pass
    text = item.preview + (f"\n{TRUNCATED_LINE}" if item.truncated else "")
    kind = item.outputType.value
    if kind == "stream":
        return {"output_type": "stream", "name": "stdout", "text": text}
    if kind == "error":
        return {"output_type": "error", "ename": "", "evalue": "", "traceback": [text]}
    data = {"data": {"text/plain": text}, "metadata": {}}
    if kind == "execute_result":
        return {"output_type": "execute_result", "execution_count": count, **data}
    return {"output_type": "display_data", **data}
