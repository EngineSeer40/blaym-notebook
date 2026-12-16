"""Blaym's Go kernel proxy: the bundled binary and the Jupyter provisioner that uses it."""

from pathlib import Path

__all__ = ["binary_path"]


def binary_path() -> Path:
    """Where the bundled `blaym-kernel` binary lives (it may not exist)."""
    return Path(__file__).parent / "bin" / "blaym-kernel"
