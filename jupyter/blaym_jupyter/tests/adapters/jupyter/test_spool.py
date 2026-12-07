import asyncio
import json

import pytest

from blaym_jupyter.adapters.jupyter.kernel_binding import KernelBindings
from blaym_jupyter.adapters.jupyter.kernels import ExecuteRequest, KernelAdapter


class Recorder:
    def __init__(self):
        self.calls = []

    def __getattr__(self, name):
        def call(*args):
            self.calls.append((name, *args))
        return call


class Sink:
    def submit(self, write):
        pass


class Registry:
    def notebook_id_for_path(self, path):
        return "notebook-1" if path == "book.ipynb" else None

    def recording(self, notebook_id):
        return notebook_id == "notebook-1"


class Clock:
    def now_ms(self):
        return 1000


class Ids:
    def new(self):
        return "id-1"


def make_adapter(*, wrapper, spool_dir=None, monkeypatch=None):
    recorder = Recorder()
    clients = []

    async def session_path(kernel_id):
        return "book.ipynb"

    def make_client(kernel_id):
        clients.append(kernel_id)
        raise AssertionError("wrapper kernels must not attach an IOPub client")

    adapter = KernelAdapter(
        recorder=recorder, sink=Sink(), bindings=KernelBindings(Registry(), session_path),
        clock=Clock(), ids=Ids(), make_client=make_client,
        kernel_info=lambda kernel_id: ("python3-blaym", "python"),
        is_wrapper=lambda kernel_id: wrapper, spool_dir=spool_dir,
    )
    if monkeypatch is not None:
        loop = asyncio.get_running_loop()

        def inline_executor(_executor, fn, *args):
            future = loop.create_future()
            try:
                future.set_result(fn(*args))
            except Exception as exc:  # noqa: BLE001
                future.set_exception(exc)
            return future

        monkeypatch.setattr(loop, "run_in_executor", inline_executor)
    return adapter, recorder, clients


def write_records(path, records):
    path.write_bytes(b"".join((json.dumps(record) + "\n").encode() for record in records))


@pytest.mark.asyncio
async def test_wrapper_kernel_skips_iopub_and_websocket_run_sources():
    adapter, recorder, clients = make_adapter(wrapper=True)
    adapter.kernel_started("k1")
    adapter.execute_requested("k1", ExecuteRequest("websocket-run", "cell-1", "1+1", False))
    adapter.execute_replied("k1", "websocket-run", {"status": "ok"})
    await asyncio.sleep(0.02)

    assert clients == []
    assert not any(call[0] == "run_requested" for call in recorder.calls)
    await adapter.close()


@pytest.mark.asyncio
async def test_spool_records_feed_run_and_messages_once_and_remove_after_processing(tmp_path, monkeypatch):
    spool = tmp_path / "k1-1.jsonl"
    write_records(spool, [
        {"kind": "spool_started", "kernel_id": "k1"},
        {"kind": "execute_request", "msg_id": "run-1", "cellId": "cell-uri-1", "code": "print(1)",
         "silent": False},
        {"kind": "message", "channel": "iopub", "msg_type": "execute_input", "parent": "run-1",
         "content": {"execution_count": 4, "code": "print(1)"}},
        {"kind": "message", "channel": "iopub", "msg_type": "stream", "parent": "run-1",
         "content": {"name": "stdout", "text": "1\n"}},
        {"kind": "message", "channel": "shell", "msg_type": "execute_reply", "parent": "run-1",
         "content": {"status": "ok", "execution_count": 4}},
        {"kind": "message", "channel": "iopub", "msg_type": "status", "parent": "run-1",
         "content": {"execution_state": "idle"}},
        {"kind": "execute_request", "msg_id": "silent-1", "cellId": "cell-uri-1", "code": "x", "silent": True},
        {"kind": "wrapper_exit", "code": 0},
    ])
    adapter, recorder, clients = make_adapter(wrapper=True, spool_dir=tmp_path, monkeypatch=monkeypatch)
    adapter.kernel_started("k1")
    try:
        for _ in range(50):
            if not spool.exists() and any(call[0] == "kernel_message" for call in recorder.calls):
                break
            await asyncio.sleep(0.02)

        requests = [call for call in recorder.calls if call[0] == "run_requested"]
        messages = [call for call in recorder.calls if call[0] == "kernel_message"]
        assert len(requests) == 1
        assert requests[0][3:6] == ("run-1", "cell-uri-1", "print(1)")
        assert any(call[3] == "execute_input" and call[4]["execution_count"] == 4 for call in messages)
        assert any(call[3] == "stream" and call[4]["text"] == "1\n" for call in messages)
        assert clients == []
        assert not spool.exists()
    finally:
        await adapter.close()

@pytest.mark.asyncio
async def test_incomplete_wrapper_spool_is_kept_for_recovery(tmp_path, monkeypatch):
    spool = tmp_path / "k1-1.jsonl"
    write_records(spool, [
        {"kind": "spool_started", "kernel_id": "k1"},
        {"kind": "execute_request", "msg_id": "run-1", "cellId": "cell-1", "code": "1+1", "silent": False},
    ])
    adapter, recorder, clients = make_adapter(wrapper=True, spool_dir=tmp_path, monkeypatch=monkeypatch)
    adapter.kernel_started("k1")
    try:
        await asyncio.sleep(0.25)
        assert spool.exists()
        assert sum(call[0] == "run_requested" for call in recorder.calls) == 1
    finally:
        await adapter.close()

@pytest.mark.asyncio
async def test_abnormal_wrapper_exit_records_one_generic_restart_with_jupyter_action(tmp_path, monkeypatch):
    spool = tmp_path / "k1-1.jsonl"
    write_records(spool, [
        {"kind": "spool_started", "kernel_id": "k1", "pid": 42},
        {"kind": "execute_request", "msg_id": "run-before-crash", "cellId": "cell-1",
         "code": "1+1", "silent": False},
        {"kind": "exit_record", "code": 3, "signal": "", "shutdown_seen": False,
         "restart": False, "reason": "exited"},
        {"kind": "wrapper_exit", "code": 3},
    ])
    adapter, recorder, clients = make_adapter(wrapper=True, spool_dir=tmp_path, monkeypatch=monkeypatch)
    adapter.kernel_started("k1")
    try:
        for _ in range(50):
            if not spool.exists():
                break
            await asyncio.sleep(0.02)

        # The server can report the same restart after the spool exit was processed.
        adapter.kernel_restarted("k1")
        await asyncio.sleep(0.02)

        restarts = [call for call in recorder.calls if call[0] == "kernel_restarted"]
        assert len(restarts) == 1
        assert restarts[0][3] == "unknown"
        assert len(restarts[0]) == 5  # kernel ref/id, generic reason, timestamp; no exit code/signal
        assert clients == []
        assert not spool.exists()
    finally:
        await adapter.close()

    # The opposite arrival order is possible too: the server reports restart
    # before the polling task has delivered the wrapper's final records.
    spool2 = tmp_path / "k1-2.jsonl"
    write_records(spool2, [
        {"kind": "spool_started", "kernel_id": "k1", "pid": 43},
        {"kind": "execute_request", "msg_id": "run-before-crash-2", "cellId": "cell-1",
         "code": "2+2", "silent": False},
        {"kind": "exit_record", "code": 3, "signal": "", "shutdown_seen": False,
         "restart": False, "reason": "exited"},
        {"kind": "wrapper_exit", "code": 3},
    ])
    adapter2, recorder2, clients2 = make_adapter(wrapper=True, spool_dir=tmp_path, monkeypatch=monkeypatch)
    adapter2.kernel_started("k1")
    adapter2.kernel_restarted("k1")
    try:
        for _ in range(50):
            if not spool2.exists():
                break
            await asyncio.sleep(0.02)
        restarts2 = [call for call in recorder2.calls if call[0] == "kernel_restarted"]
        assert len(restarts2) == 1
        assert restarts2[0][3] == "unknown"
        assert len(restarts2[0]) == 5
        assert clients2 == []
        assert not spool2.exists()
    finally:
        await adapter2.close()

    # A shutdown action can arrive before the spool poller sees the wrapper's final
    # records. Keep the original lane/binding until that exit record is applied.
    spool3 = tmp_path / "k1-3.jsonl"
    write_records(spool3, [
        {"kind": "spool_started", "kernel_id": "k1", "pid": 44},
        {"kind": "execute_request", "msg_id": "run-before-crash-3", "cellId": "cell-1",
         "code": "3+3", "silent": False},
        {"kind": "exit_record", "code": 3, "signal": "", "shutdown_seen": False,
         "restart": False, "reason": "exited"},
        {"kind": "wrapper_exit", "code": 3},
    ])
    adapter3, recorder3, clients3 = make_adapter(wrapper=True, spool_dir=tmp_path, monkeypatch=monkeypatch)
    adapter3.kernel_started("k1")
    adapter3.kernel_shutdown("k1")
    try:
        for _ in range(50):
            if not spool3.exists():
                break
            await asyncio.sleep(0.02)
        restarts3 = [call for call in recorder3.calls if call[0] == "kernel_restarted"]
        assert len(restarts3) == 1
        assert restarts3[0][3] == "unknown"
        assert clients3 == []
        assert not spool3.exists()
    finally:
        await adapter3.close()
