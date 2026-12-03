"""Jupyter kernel provisioner that starts every kernel behind the Blaym Go proxy."""

import logging
import os
from typing import Any

from jupyter_client.provisioning.local_provisioner import LocalProvisioner

from blaym_kernel import binary_path

log = logging.getLogger(__name__)

# The placeholder go-kernel/cmd/blaym-kernel/run.go replaces with the child's connection file.
PLACEHOLDER = "@CHILD_CONNECTION_FILE@"


class BlaymProvisioner(LocalProvisioner):
    """LocalProvisioner whose launch command runs the kernel through `blaym-kernel run`."""

    blaym_wrapped = False

    async def pre_launch(self, **kwargs: Any) -> dict[str, Any]:
        kwargs = await super().pre_launch(**kwargs)
        self.blaym_wrapped = False
        spool = os.environ.get("BLAYM_SPOOL_DIR")
        binary = binary_path()
        km = self.parent
        if not spool:
            reason = "BLAYM_SPOOL_DIR is not set"
        elif not os.access(binary, os.X_OK):
            reason = f"binary missing or not executable: {binary}"
        elif km is None:
            reason = "no kernel manager"
        elif km.curve_publickey is not None:
            reason = "kernel transport encryption is on"
        else:
            reason = ""
        if reason:
            log.info("blaym-kernel standing aside: %s", reason)
            return kwargs
        connection_file = km.connection_file
        child = [a.replace(connection_file, PLACEHOLDER) for a in kwargs["cmd"]]
        kwargs["cmd"] = [
            str(binary), "run", "--connection-file", str(connection_file),
            "--spool-dir", spool, "--", *child,
        ]
        self.blaym_wrapped = True
        return kwargs
