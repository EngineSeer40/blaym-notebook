"""Read complete records from Go kernel wrapper JSONL spools.

The reader keeps a byte offset per file so a partial last line can be retried on
the next poll. Call ``remove_completed`` only after the lane has applied the
records through ``wrapper_exit``.
"""

from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class SpoolRecord:
    path: Path
    kernel_id: str
    record: dict[str, Any]

    @property
    def complete(self) -> bool:
        return self.record.get("kind") == "wrapper_exit"


class SpoolReader:
    """Incrementally read every spool in one private directory."""

    def __init__(self, directory: str | Path):
        self.directory = Path(directory)
        self._offsets: dict[Path, int] = {}
        self._kernel_ids: dict[Path, str] = {}
        self._lock = threading.Lock()

    def read_available(self) -> list[SpoolRecord]:
        with self._lock:
            return self._read_available()

    def _read_available(self) -> list[SpoolRecord]:
        records: list[SpoolRecord] = []
        try:
            paths = sorted(self.directory.glob("*.jsonl"))
        except OSError:
            return records
        present = set(paths)
        for path in list(self._offsets):
            if path not in present:
                self._offsets.pop(path, None)
                self._kernel_ids.pop(path, None)
        for path in paths:
            offset = self._offsets.get(path, 0)
            try:
                with path.open("rb") as stream:
                    stream.seek(offset)
                    while True:
                        line_start = stream.tell()
                        line = stream.readline()
                        if not line or not line.endswith(b"\n"):
                            # Keep the offset at the beginning of an incomplete line.
                            self._offsets[path] = line_start
                            break
                        self._offsets[path] = stream.tell()
                        try:
                            value = json.loads(line)
                        except (UnicodeDecodeError, json.JSONDecodeError):
                            continue
                        if not isinstance(value, dict):
                            continue
                        if value.get("kind") == "spool_started":
                            kernel_id = value.get("kernel_id")
                            if isinstance(kernel_id, str) and kernel_id:
                                self._kernel_ids[path] = kernel_id
                        kernel_id = self._kernel_ids.get(path)
                        if kernel_id:
                            records.append(SpoolRecord(path, kernel_id, value))
            except OSError:
                # A wrapper can rotate/remove a spool while the directory is scanned.
                continue
        return records

    def remove_completed(self, record: SpoolRecord) -> bool:
        """Remove a spool only when called for its final wrapper-exit record."""
        if not record.complete:
            return False
        with self._lock:
            try:
                record.path.unlink(missing_ok=True)
            except OSError:
                return False
            self._offsets.pop(record.path, None)
            self._kernel_ids.pop(record.path, None)
            return True
