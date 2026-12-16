"""Compare ordinary and wrapped ipykernel outputs.

Usage: python testdata/parity.py /path/to/blaym-kernel

This is a manual integration check, not a pytest test. It writes all kernelspec
and spool data beneath a fresh temporary directory.
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

from jupyter_client.kernelspec import KernelSpecManager
from jupyter_client.manager import KernelManager


def start_plain():
    manager = KernelManager(kernel_name="python3")
    manager.start_kernel()
    client = manager.client()
    client.start_channels()
    client.wait_for_ready(timeout=30)
    return manager, client


def start_wrapped(binary: Path, work: Path):
    wrapper = work / "kernels" / "parity"
    wrapper.mkdir(parents=True)
    spool = work / "spool"
    spec = {
        "argv": [str(binary), "run", "--connection-file", "{connection_file}",
                 "--spool-dir", str(spool), "--", sys.executable, "-m",
                 "ipykernel_launcher", "-f", "@CHILD_CONNECTION_FILE@"],
        "display_name": "parity",
        "language": "python",
    }
    (wrapper / "kernel.json").write_text(json.dumps(spec))
    manager = KernelManager(
        kernel_name="parity",
        kernel_spec_manager=KernelSpecManager(kernel_dirs=[str(work / "kernels")]),
    )
    manager.start_kernel()
    client = manager.client()
    client.start_channels()
    client.wait_for_ready(timeout=30)
    return manager, client, spool


def execute(client, code: str):
    messages = []

    def output(msg):
        kind = msg["header"].get("msg_type")
        content = msg.get("content") or {}
        if kind == "stream":
            messages.append((kind, content.get("name"), content.get("text")))
        elif kind in ("display_data", "execute_result"):
            messages.append((kind, content.get("data")))
        elif kind == "error":
            messages.append((kind, content.get("ename"), content.get("evalue")))

    reply = client.execute_interactive(
        code,
        timeout=30,
        output_hook=output,
        allow_stdin=True,
        stdin_hook=lambda _msg: client.input("parity-input"),
    )
    return {"status": reply["content"].get("status"), "messages": messages}


def main() -> int:
    binary = Path(sys.argv[1]).resolve()
    work = Path(tempfile.mkdtemp(prefix="blaym-parity-"))
    plain_manager, plain_client = start_plain()
    wrapped_manager, wrapped_client, spool = start_wrapped(binary, work)
    checks = [
        ("print", "print('hello')"),
        ("result", "41 + 1"),
        ("error", "1 / 0"),
        ("input", "print('typed:', input('name? '))"),
    ]
    failed = []
    try:
        for label, code in checks:
            plain = execute(plain_client, code)
            wrapped = execute(wrapped_client, code)
            ok = plain == wrapped
            print("PASS" if ok else "FAIL", label)
            if not ok:
                print("  plain:", plain)
                print("  wrapped:", wrapped)
                failed.append(label)
    finally:
        plain_client.stop_channels()
        wrapped_client.stop_channels()
        plain_manager.shutdown_kernel()
        wrapped_manager.shutdown_kernel()

    spool_kinds = [json.loads(line)["kind"] for path in spool.glob("*.jsonl")
                   for line in path.read_text().splitlines()]
    for kind in ("execute_request", "exit_record", "wrapper_exit"):
        ok = kind in spool_kinds
        print("PASS" if ok else "FAIL", "spool has", kind)
        if not ok:
            failed.append(kind)
    print("evidence:", work)
    return int(bool(failed))


if __name__ == "__main__":
    raise SystemExit(main())
