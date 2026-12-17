<p align="center">
  <a href="https://www.blaym.io"><img src="https://blaym.io/images/blaym.png" alt="Blaym" height="96"></a>
</p>

<h1 align="center">Blaym for Jupyter</h1>

<h3 align="center"><a href="https://www.blaym.io">www.blaym.io</a></h3>

<p align="center">
  <a href="https://pypi.org/project/blaym-jupyter/"><img src="https://img.shields.io/pypi/v/blaym-jupyter?label=PyPI&color=7c3aed" alt="PyPI"></a>
  <a href="https://pypi.org/project/blaym-kernel/"><img src="https://img.shields.io/pypi/v/blaym-kernel?label=Go%20kernel&color=0d9488" alt="Go kernel"></a>
  <a href="https://pypi.org/project/blaym-jupyter/"><img src="https://img.shields.io/pypi/pyversions/blaym-jupyter?label=Python" alt="Python"></a>
  <a href="https://github.com/EngineSeer40/blaym-notebook/blob/master/LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue" alt="License"></a>
</p>

Version history and branching for Jupyter notebooks. Blaym records every change to a notebook as it happens: cell edits, runs and their outputs, charts included. Look back at any moment, see the notebook exactly as it was, and branch from it without losing what you have now. History stays on your machine.

Works in JupyterLab 4 and Notebook 7. VS Code support is coming and is not released yet.

<p align="center">
  <img src="https://raw.githubusercontent.com/EngineSeer40/blaym-notebook/master/jupyter/screenshot_change_tab.jpg" alt="Blaym history view in JupyterLab, showing the Changes tab" width="800">
  <br><br>
  <img src="https://raw.githubusercontent.com/EngineSeer40/blaym-notebook/master/jupyter/screenshot_tree_tab.jpg" alt="Blaym history view in JupyterLab, showing two branches" width="800">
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

### Optional: the Go kernel recorder

A supported, optional wrapper. It records every kernel message with the exact cell, invisibly, for every kernel Jupyter starts. See [its documentation](https://www.blaym.io/docs/how-to/go-kernel-recorder) for when it steps aside.

```bash
# With uv
uv pip install 'blaym-jupyter[go-kernel]'

# With pip
pip install 'blaym-jupyter[go-kernel]'
```

The Go kernel recorder currently supports Linux x86_64 only. On other systems the extra installs nothing and Blaym records as normal.

## How it works

1. **Record:** switch on **Blaym** in the notebook's toolbar. Recording is set for each notebook and carries across sessions.
2. **Look back:** click **History**, then pick any moment to see the notebook and its outputs as they were. This view is read-only.
3. **Explore:** the **Tree** tab shows events such as branching, edits, cell outputs, charts and kernel restarts. **Changes** shows a more traditional diff view.
4. **Branch:** click **branch from here** to continue from any moment. Your earlier work is kept on its own branch. **Switch to this branch** loads that branch and its history into your notebook.

Switching branches starts a fresh kernel, so you will need to re-run your cells.

If you use Jupyter AI, its chat (prompts, replies and tool calls, with secrets hidden) is read from the chat file and recorded once it touches a notebook that is recording. The Prompts tab links each prompt to the changes that followed. Tested with Jupyter AI 3.2.0 and 3.3.0.

## Documentation

Full documentation is at **[www.blaym.io/docs](https://www.blaym.io/docs)**.

- [Introduction to Blaym](https://www.blaym.io/docs/tutorials/getting-started)
- [How to install](https://www.blaym.io/docs/how-to/install)
- [Known limitations](https://www.blaym.io/docs/reference/known-limitations)

## Additional info

- Blaym tries to hide sensitive information, such as API keys and passwords, before storing anything. It doesn't always succeed, so use with caution.
- All data is stored locally in SQLite and is accessible to you.
- If you use Jupyter AI, its tool server on `localhost:3001` has no sign-in, so any program on your machine can use it to change notebooks.

## License

Apache 2.0. See [LICENSE](https://github.com/EngineSeer40/blaym-notebook/blob/master/LICENSE).
