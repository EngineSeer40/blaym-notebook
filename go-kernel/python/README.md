# blaym-kernel

An optional, supported wrapper. Linux x86_64 only.

Blaym's Go proxy for Jupyter kernels. Once installed, every kernel Jupyter starts
(Python, R, Julia, any conda environment) runs behind the proxy, which writes what
the kernel does to a spool folder that the Blaym service reads. Nothing is selected
and no kernelspec is changed.

Install it through Blaym, not on its own: `uv pip install 'blaym-jupyter[go-kernel]'`
(or `pip install 'blaym-jupyter[go-kernel]'`).

It works by setting Jupyter's default kernel provisioner to `blaym-provisioner`.

To turn it off, uninstall it: `pip uninstall blaym-kernel`.

The provisioner stands aside, and the kernel starts as usual, when:

- `BLAYM_SPOOL_DIR` is not set (the Blaym server extension sets it);
- the bundled binary is missing or not executable;
- kernel transport encryption (Curve keys) is switched on.
