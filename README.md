<p align="center">
  <a href="https://www.blaym.io"><img src="https://blaym.io/images/blaym.png" alt="Blaym" height="96"></a>
</p>

<h1 align="center">Blaym for Jupyter</h1>

<p align="center">
  <a href="https://www.blaym.io">Website</a> · <a href="https://www.blaym.io/docs">Documentation</a> · <a href="https://pypi.org/project/blaym-jupyter/">PyPI</a>
</p>

<p align="center">
  <a href="https://pypi.org/project/blaym-jupyter/"><img src="https://img.shields.io/pypi/v/blaym-jupyter?label=blaym-jupyter" alt="blaym-jupyter on PyPI"></a>
</p>

Blaym records a notebook session as it happens: every code change, whether made by you or by AI, every cell run and its output. You can look back at any moment, see what the notebook and its outputs looked like then, compare it with now, and branch off from a good point to try something different. Everything stays on your own machine.

It is built for the iterative, non-linear work of data science and analysis, where ideas that worked once get overwritten and git commits miss everything in between.

Currently in alpha: JupyterLab 4 and Notebook 7.

## Install

```bash
uv pip install blaym-jupyter
```

or `pip install blaym-jupyter`. See the [package README](jupyter/README.md) for details and the optional Go kernel recorder.

## Packages

| Package | What it is |
| --- | --- |
| [blaym-jupyter](https://pypi.org/project/blaym-jupyter/) | The JupyterLab and Notebook 7 extension. This is the one to install. |
| [blaym-notebook](https://pypi.org/project/blaym-notebook/) | The editor-neutral core: history, store, service and recording. Installed with blaym-jupyter. |
| [blaym-notebook-types](https://pypi.org/project/blaym-notebook-types/) | Shared contracts, from [blaym-notebook-types](https://github.com/EngineSeer40/blaym-notebook-types). Installed with blaym-jupyter. |
| [blaym-kernel](https://pypi.org/project/blaym-kernel/) | Optional Go kernel recorder (experimental, Linux x86_64): `blaym-jupyter[go-kernel]`. |
