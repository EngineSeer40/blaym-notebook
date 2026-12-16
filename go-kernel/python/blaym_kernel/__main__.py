"""`blaym-kernel` console script: exec the bundled binary with the same arguments."""

import os
import sys

from blaym_kernel import binary_path


def main() -> None:
    binary = binary_path()
    if not os.access(binary, os.X_OK):
        print(f"blaym-kernel: bundled binary not found or not executable: {binary}", file=sys.stderr)
        raise SystemExit(3)
    os.execv(binary, [str(binary), *sys.argv[1:]])


if __name__ == "__main__":
    main()
