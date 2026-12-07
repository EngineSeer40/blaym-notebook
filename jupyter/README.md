# Blaym for Jupyter

History and branching tool for Jupyter notebooks. Blaym records your code changes, cell runs and outputs, and displays them in a browser UI that provides intuitive navigation through diff views and git tree style branches.

Currently in alpha release: JupyterLab 4 and Notebook 7.

Website: [www.blaym.io](https://www.blaym.io) · Documentation: [www.blaym.io/docs](https://www.blaym.io/docs)


## Screenshots



![Blaym history view in JupyterLab, showing the Changes tab](https://raw.githubusercontent.com/EngineSeer40/blaym-notebook/master/jupyter/screenshot_change_tab.jpg)

![Blaym history view in JupyterLab, showing two branches](https://raw.githubusercontent.com/EngineSeer40/blaym-notebook/master/jupyter/screenshot_tree_tab.jpg)



## Install

Requires Python 3.11 or newer. In the environment where Jupyter is installed:

```bash
uv pip install blaym-jupyter   
```
OR
```bash
pip install blaym-jupyter
```

### Optional: the Go kernel recorder (experimental)

It records every kernel message with the exact cell, invisibly, for every kernel you pick. See [its documentation](https://www.blaym.io/docs/how-to/go-kernel-recorder) for when it steps aside.

```bash
uv pip install 'blaym-jupyter[go-kernel]'
```
OR
```bash
pip install 'blaym-jupyter[go-kernel]'
```

The Go kernel for Blaym currently supports Linux x86_64 only; on other systems the extra installs nothing and Blaym records as normal.

## How it works

1. **Record:** switch on **Blaym** in the notebook's toolbar. Recording is set for each notebook and will carry across between sessions.
2. Click **History**, then pick any moment to see the notebook and its outputs as they were. This view is read-only. 
3. **Tree** tab will show events such as branching, edits, cell output, charts, kernel restarts. **Changes** shows a more traditional diff view.
4. You can click **branch from here** to continue from any moment in time. Your earlier work is kept on its own branch. **switch to this branch** loads that branch and its history to your notebook.
- **Note:** Switching branches starts a fresh kernel, so you will need to re-run the cells again.

## Coming in v0.1.0:
- Jupyter AI - Agentic prompt and code capture
- Go kernel for multi platform support and CLI 

## Coming after v0.1.0
- VS Code notebook integration

## Additional Info

- Blaym tries to hide sensitive information, such as API keys and passwords, before storing anything. It doesn't always succeed, so use with caution.
- All data stored locally in SQLite and accessible by you
- If you use Jupyter AI, its tool server on `localhost:3001` has no sign-in, so any program on your machine can use it to change notebooks.

