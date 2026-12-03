# Changelog

## 0.1.0a1

First release.

- Records notebook changes, cell runs and outputs, switched on per notebook from the status bar.
- History view: tree of branches, changes list, read-only view of the notebook at any moment, comparison with now, search.
- Branch from any moment; the notebook switches in place with a fresh kernel; "back to now" returns.
- Secrets are hidden by common patterns before anything is stored.
- Changes made to the notebook file from outside Jupyter are recorded as such.
- Not yet: Jupyter AI chat recording, retry from a prompt, collaboration mode, Classic Notebook 6, JupyterHub and remote kernels.


## 0.1.0a2

- Minor fix to overlapping ikon behaviour in Tree view.
- Updated readme with screenshots



## 0.1.0a3

- Plotly charts are now drawn in history.
- "Open the Blaym demo" opens a ready-made demo history.
- Optional Go kernel recorder on Linux, installed with `blaym-jupyter[go-kernel]`.
- The history view and the Extension Manager entry show the Blaym version and the Go kernel status.
- For development, `scripts/dev-lab.sh [FOLDER]` starts JupyterLab on a folder of your choice.
