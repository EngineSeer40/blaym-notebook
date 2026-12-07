"""Notebook identity: which known record, if any, a registering notebook is.

Pure. nbformat 4.5 and newer notebooks match by the overlap of their stable cell ids (these
survive copy and rename). Older notebooks have no stable ids, so they match only by an exact
hash of all cell sources; anything else is a new notebook. A file is taken for a record's notebook
only when it shares nearly all its cells (`CONFIDENT_SHARE`); less is left to the user.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Iterable, Optional


CONFIDENT_SHARE = 0.9  # a file this much like a record's cells, with the record's file gone, is that notebook


def match_record(
    cell_ids_stable: bool,
    fingerprint: dict[str, Any],
    records: Iterable[dict[str, Any]],
    gone: Any,
) -> Optional[dict[str, Any]]:
    """The record this content belongs to, or None. `gone(record) -> bool`: whether the record's file is missing.

    The record sharing most of its cells wins; on a tie a record whose path is gone is preferred
    (a move over a copy), then the earlier created, then the id (so the answer never depends on
    iteration order).
    """
    best: Optional[tuple[tuple[float, int, int, str], dict[str, Any]]] = None
    for rec in records:
        share = cell_share(cell_ids_stable, fingerprint, rec)
        if share <= 0:
            continue
        key = (share, 1 if not rec.get("path") or gone(rec) else 0, -int(rec.get("createdMs", 0)), _neg(rec["notebookId"]))
        if best is None or key > best[0]:
            best = (key, rec)
    return best[1] if best else None


def _neg(text: str) -> str:
    # larger key wins: invert so the smaller id wins a full tie
    return "".join(chr(0x10FFFF - ord(c)) for c in text)


def cell_share(stable: bool, fp: dict[str, Any], rec: dict[str, Any]) -> float:
    """How much of a notebook's cells a record has, 0 to 1. Stable ids: the smaller of the two shares
    of ids in common (0 when either side has none, or the stability differs). Older notebooks:
    1 on an equal source hash, else 0."""
    rfp = rec.get("fingerprint") or {}
    if stable:
        if not rec.get("cellIdsStable"):
            return 0.0
        ids, rids = set(fp.get("cellIds") or []), set(rfp.get("cellIds") or [])
        return len(ids & rids) / max(len(ids), len(rids)) if ids and rids else 0.0
    if rec.get("cellIdsStable"):
        return 0.0
    h = fp.get("sourceHash")
    return 1.0 if h and h == rfp.get("sourceHash") else 0.0


def held_share(file_ids: Iterable[str], history_ids: Iterable[str]) -> float:
    """The share of the file's cell ids that the history holds, 0 to 1 (0 when either is empty)."""
    ids, held = set(file_ids), set(history_ids)
    return len(ids & held) / len(ids) if ids and held else 0.0


def fingerprint_dict(fingerprint: Any) -> dict[str, Any]:
    out: dict[str, Any] = {"nbformat": fingerprint.nbformat, "sourceHash": fingerprint.sourceHash}
    if fingerprint.cellIds is not None:
        out["cellIds"] = list(fingerprint.cellIds)
    return out


def cell_ids_stable(nb: dict[str, Any]) -> bool:
    """True for nbformat 4.5+ whose every cell id is a non-empty string, all different."""
    ids = [c.get("id") for c in nb.get("cells") or []]
    return (nb.get("nbformat") == 4 and (nb.get("nbformat_minor") or 0) >= 5
            and all(isinstance(i, str) and i for i in ids) and len(set(ids)) == len(ids))


def notebook_fingerprint(nb: dict[str, Any]) -> dict[str, Any]:
    """The registration fingerprint, byte for byte the TypeScript rule (`notebookFingerprint`)."""
    sources = [c["source"] if isinstance(c.get("source"), str) else "".join(c.get("source") or [])
               for c in nb.get("cells") or []]
    text = json.dumps(sources, separators=(",", ":"), ensure_ascii=False)
    out: dict[str, Any] = {"nbformat": f"{nb.get('nbformat')}.{nb.get('nbformat_minor') or 0}",
                           "sourceHash": hashlib.sha256(text.encode("utf-8")).hexdigest()}
    if cell_ids_stable(nb):
        out["cellIds"] = [c["id"] for c in nb["cells"]]
    return out
