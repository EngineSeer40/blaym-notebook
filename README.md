<p align="center">
  <a href="https://www.blaym.io"><img src="https://blaym.io/images/blaym.png" alt="Blaym" height="96"></a>
</p>

<h1 align="center">Blaym for Jupyter</h1>

<h3 align="center"><a href="https://www.blaym.io">www.blaym.io</a></h3>

<p align="center">
  <a href="https://pypi.org/project/blaym-jupyter/"><img src="https://img.shields.io/pypi/v/blaym-jupyter?label=PyPI&color=7c3aed" alt="PyPI"></a>
  <a href="https://pypi.org/project/blaym-kernel/"><img src="https://img.shields.io/pypi/v/blaym-kernel?label=Go%20kernel&color=0d9488" alt="Go kernel"></a>
  <a href="https://pypi.org/project/blaym-jupyter/"><img src="https://img.shields.io/pypi/pyversions/blaym-jupyter?label=Python" alt="Python"></a>
  <a href="jupyter/LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue" alt="License"></a>
</p>

Version history and branching for Jupyter notebooks. Blaym records every change to a notebook as it happens: cell edits, runs and their outputs, charts included. Look back at any moment, see the notebook exactly as it was, and branch from it without losing what you have now. History stays on your machine.

Works in JupyterLab 4 and Notebook 7. VS Code support is coming and is not released yet.

<p align="center">
  <img src="https://raw.githubusercontent.com/EngineSeer40/blaym-notebook/master/jupyter/screenshot_tree_tab.jpg" alt="Blaym history view in JupyterLab, showing two branches" width="600">
</p>

## Install

Requires Python 3.11 or newer. Install into the same environment as Jupyter:

```bash
# With uv
uv pip install blaym-jupyter

# With pip
pip install blaym-jupyter
```

Then start Jupyter as usual (`jupyter lab` or `jupyter notebook`). A **Blaym** switch appears in each notebook's toolbar.

To add the optional Go kernel recorder (supported, Linux x86_64 only):

```bash
# With uv
uv pip install 'blaym-jupyter[go-kernel]'

# With pip
pip install 'blaym-jupyter[go-kernel]'
```

## Documentation

Full documentation is at **[www.blaym.io/docs](https://www.blaym.io/docs)**.

- [Introduction to Blaym](https://www.blaym.io/docs/tutorials/getting-started)
- [How to install](https://www.blaym.io/docs/how-to/install)
- [Known limitations](https://www.blaym.io/docs/reference/known-limitations)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

Apache 2.0. See [LICENSE](LICENSE).
