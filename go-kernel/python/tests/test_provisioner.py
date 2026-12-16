import asyncio
import stat
from types import SimpleNamespace

import pytest

from blaym_kernel import provisioner as prov

CF = "/run/user/1/jupyter/kernel-abc.json"
ARGV = ["/opt/conda/envs/dev/bin/python", "-m", "ipykernel_launcher", f"--f={CF}", "-f", CF]


def make(monkeypatch, tmp_path, *, spool=True, binary=True, curve=None):
    exe = tmp_path / "blaym-kernel"
    if binary:
        exe.write_text("#!/bin/sh\n")
        exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setattr(prov, "binary_path", lambda: exe)
    if spool:
        monkeypatch.setenv("BLAYM_SPOOL_DIR", str(tmp_path / "spool"))
    else:
        monkeypatch.delenv("BLAYM_SPOOL_DIR", raising=False)

    async def parent_pre_launch(self, **kwargs):
        return {"cmd": list(ARGV)}

    monkeypatch.setattr(prov.LocalProvisioner, "pre_launch", parent_pre_launch)
    p = prov.BlaymProvisioner.__new__(prov.BlaymProvisioner)
    km = SimpleNamespace(connection_file=CF, curve_publickey=curve)
    monkeypatch.setattr(prov.BlaymProvisioner, "parent", km)  # replaces the traitlet
    return p, exe


def test_wraps_kernel_command(monkeypatch, tmp_path):
    p, exe = make(monkeypatch, tmp_path)
    cmd = asyncio.run(p.pre_launch())["cmd"]
    assert cmd[:2] == [str(exe), "run"]
    assert cmd[cmd.index("--connection-file") + 1] == CF
    assert cmd[cmd.index("--spool-dir") + 1] == str(tmp_path / "spool")
    assert cmd[cmd.index("--") + 1 :] == [*ARGV[:3], f"--f={prov.PLACEHOLDER}", "-f", prov.PLACEHOLDER]
    assert p.blaym_wrapped is True


@pytest.mark.parametrize("condition", ["no_spool", "no_binary", "curve"])
def test_stands_aside(monkeypatch, tmp_path, condition):
    p, _ = make(
        monkeypatch,
        tmp_path,
        spool=condition != "no_spool",
        binary=condition != "no_binary",
        curve=b"key" if condition == "curve" else None,
    )
    assert asyncio.run(p.pre_launch())["cmd"] == ARGV
    assert p.blaym_wrapped is False
