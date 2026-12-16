"""Start the wrapper around a real ipykernel and try the basics.

Run it with a Python that has ipykernel and jupyter_client:
    python testdata/smoke.py bin/blaym-kernel
"""

import json
import sys
import tempfile
from pathlib import Path

from jupyter_client.kernelspec import KernelSpecManager
from jupyter_client.manager import KernelManager

# --- 1. Write a temporary kernelspec that runs your binary -------------------
# Everything goes in a new temporary folder; your real kernels are not touched.
wrapper = str(Path(sys.argv[1]).resolve())
work = Path(tempfile.mkdtemp(prefix="blaym-smoke-"))
spec = work / "kernels" / "smoke"
spec.mkdir(parents=True)
(spec / "kernel.json").write_text(
    json.dumps(
        {
            "argv": [
                wrapper,
                "run",
                "--connection-file",
                "{connection_file}",
                "--spool-dir",
                str(work / "spool"),
                "--",
                sys.executable,
                "-m",
                "ipykernel_launcher",
                "-f",
                "@CHILD_CONNECTION_FILE@",
            ],
            "display_name": "smoke",
            "language": "python",
        }
    )
)

# --- 2. Start it the way Jupyter would, and connect a client -----------------
km = KernelManager(
    kernel_name="smoke",
    kernel_spec_manager=KernelSpecManager(kernel_dirs=[str(work / "kernels")]),
)
km.start_kernel()
kc = km.client()
kc.start_channels()
failed = []


# --- 3. A helper: run some code and look for a piece of text in the results ---
def run(label, code, expect):
    seen = []
    reply = kc.execute_interactive(
        code,
        timeout=30,
        output_hook=lambda m: seen.append(json.dumps(m["content"])),
        allow_stdin=True,
        stdin_hook=lambda m: kc.input("bob"),
    )  # answers input()
    ok = expect in " ".join(seen)
    print(
        "PASS" if ok else "FAIL",
        label,
        "" if ok else (reply["content"]["status"], seen),
    )
    if not ok:
        failed.append(label)


# --- 4. The checks; "finally" stops the kernel even if one of them crashes ----
try:
    kc.wait_for_ready(timeout=30)
    run("print", "print('hello')", "hello")
    run("result", "1 + 41", "42")
    run("error", "1/0", "ZeroDivisionError")
    run("input", "print('got', input('name? '))", "got bob")
finally:
    kc.stop_channels()
    km.shutdown_kernel()

# --- 5. Check that the spool holds each kind of record -----------------------
kinds = [
    json.loads(line)["kind"]
    for f in (work / "spool").glob("*.jsonl")
    for line in f.open()
]
for kind in (
    "spool_started",
    "child_started",
    "execute_request",
    "message",
    "exit_record",
    "wrapper_exit",
):
    ok = kind in kinds
    print("PASS" if ok else "FAIL", "spool has", kind)
    if not ok:
        failed.append(kind)
print("spool folder:", work / "spool")
sys.exit(1 if failed else 0)
