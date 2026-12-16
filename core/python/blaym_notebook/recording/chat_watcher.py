"""The chat watcher: chat files read into the history of the notebooks they touch.

Neutral: the adapter supplies how a chat file is parsed (`ChatReader`: a path in, the chat's
messages per notebook it touches out) and how a notebook's stored chat is read back (`StoredChat`,
for seeding). Chat files are looked for in the folders of recorded notebooks and in the server root
(`suffix` names them), polled by modification time and size; a change is read after a short
debounce, so a prompt is stored before the changes it causes. A file that cannot be read keeps the
last good read (a second look first, as the file watcher does for a half-written notebook), and
only a second failure opens a `chat` gap for the notebooks it last touched.
"""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from typing import Any, Callable

from blaym_notebook.recording.chat import ChatDetector, ChatMessage
from blaym_notebook.recording.sink import PendingWrite

log = logging.getLogger("blaym_notebook.chat_watcher")

# a chat file larger than this is not read: the watcher parses a whole file on every change
CHAT_FILE_MAX_BYTES = 64 * 1024 * 1024

ChatReader = Callable[[Path], "dict[str, list[ChatMessage]]"]  # chat file -> messages per notebook id
StoredChat = Callable[[str], "list[ChatMessage]"]  # notebook id -> the chat already stored for it


class ChatWatcher:
    def __init__(self, registry: Any, sink: Any, detector: ChatDetector, reader: ChatReader,
                 stored: StoredChat, scheduler: Any, base_dir: Path, *, suffix: str,
                 debounce_ms: int = 300, poll_ms: int = 1000):
        self._reg, self._sink, self._det, self._read, self._stored = registry, sink, detector, reader, stored
        self._sched, self._base, self._suffix = scheduler, Path(base_dir), suffix
        self._debounce, self._poll = debounce_ms, poll_ms
        self._lock = threading.Lock()
        self._timers: dict[str, Callable[[], None]] = {}
        self._sig: dict[str, Any] = {}
        self._seeded: set[str] = set()
        self._touched: dict[str, set[str]] = {}  # chat path -> notebooks of its last good read
        self._closed = False
        self._warned: set[tuple[str, int]] = set()  # (path, size) already reported as too large

    def status(self) -> dict[str, str]:
        return {"mode": "polling", "reason": "chat files are checked every second"}

    def start(self) -> None:
        self._tick()

    def close(self) -> None:
        with self._lock:
            self._closed = True
            timers, self._timers = list(self._timers.values()), {}
        for cancel in timers:
            cancel()

    def _tick(self) -> None:
        if self._closed:
            return
        try:
            folders = {""} | {os.path.dirname(p) for _nb, p, _last in self._reg.watched()}
            for folder in folders:
                for path, sig in self._chat_files(folder):
                    if self._sig.get(path) != sig:
                        self._sig[path] = sig
                        self.schedule(path)
        except Exception as exc:  # noqa: BLE001 - the watcher never takes the server down
            log.warning("chat watcher tick failed: %s", type(exc).__name__)
        finally:
            if not self._closed:
                self._sched.call_later(self._poll, self._tick)

    def _chat_files(self, folder: str) -> list[tuple[str, Any]]:
        try:
            with os.scandir(self._base / folder) as it:
                out = []
                for e in it:
                    if not e.name.endswith(self._suffix) or not e.is_file(follow_symlinks=False):
                        continue
                    st = e.stat()
                    path = os.path.join(folder, e.name)
                    if st.st_size > CHAT_FILE_MAX_BYTES:
                        if (path, st.st_size) not in self._warned:
                            self._warned.add((path, st.st_size))
                            log.warning("chat file %s skipped: %d bytes is over the %d byte limit",
                                        path, st.st_size, CHAT_FILE_MAX_BYTES)
                        continue
                    out.append((path, (st.st_mtime_ns, st.st_size)))
                return out
        except OSError:
            return []

    def schedule(self, path: str, attempt: int = 0) -> None:
        """Read `path` after the debounce; a newer call for the same path replaces an older one."""
        with self._lock:
            if self._closed:
                return
            old = self._timers.pop(path, None)
            if old:
                old()
            self._timers[path] = self._sched.call_later(self._debounce, lambda: self.check(path, attempt))

    def check(self, path: str, attempt: int = 0) -> None:
        with self._lock:
            self._timers.pop(path, None)
        try:
            self._check(path, attempt)
        except Exception as exc:  # noqa: BLE001
            log.warning("a chat check failed: %s", type(exc).__name__, exc_info=True)

    def _check(self, path: str, attempt: int) -> None:
        try:
            per_notebook = self._read(self._base / path)
        except Exception:  # noqa: BLE001 - a half-written file: look once more, then it is a gap
            if attempt == 0:
                return self.schedule(path, 1)
            for nb_id in self._touched.get(path, ()):
                self._submit(nb_id, self._det.failed(nb_id))
            return
        self._touched[path] = set(per_notebook)
        for nb_id, messages in per_notebook.items():
            if nb_id not in self._seeded:
                self._seeded.add(nb_id)
                self._det.seed(nb_id, self._stored(nb_id))
            self._submit(nb_id, self._det.read(nb_id, messages))

    def _submit(self, nb_id: str, events: list[dict]) -> None:
        if events:
            self._sink.submit(PendingWrite(nb_id, events, {}))
