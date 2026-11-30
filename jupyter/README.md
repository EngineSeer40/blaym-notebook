# Blaym for Jupyter

Blaym records a notebook session as it happens: every code change, whether made by a user or by AI, and every cell output. Later you can look back at any moment, see what the notebook and its outputs looked like, and get that state back. From any moment you can branch off and try something different. Everything stays on your own machine.

This is an early release alpha (0.1.0a1). It works in JupyterLab 4 and Notebook 7.

## Install

With [uv](https://docs.astral.sh/uv/) (recommended), in the environment where Jupyter is installed:

```bash
uv pip install blaym-jupyter
```

Or with pip:

```bash
pip install blaym-jupyter
```

This installs everything Blaym needs, including its history store (SQLite comes with Python, so nothing else is set up). Restart Jupyter afterwards.

Requirements: Python 3.11 or newer, JupyterLab 4 or newer (or Notebook 7).

## Turn recording on

Recording is switched on for each notebook. Open the notebook and use the switch next to **Blaym** in the status bar at the bottom of the window (on is coloured, off is grey). Switch it again to stop recording that notebook. The **History** button beside it opens the history. To record every notebook you open without a click, turn on "Record notebooks automatically" in Settings, under Blaym for Jupyter; a notebook you have switched off stays off.

If another tab or window is already recording the same notebook, the status bar says so and offers **record here** to move recording to the tab you are in.

## Open the history

Open the command palette and run **Blaym: show history**. By default it opens in a panel of JupyterLab. In Settings, under Blaym for Jupyter, "History view placement" can be changed to open it in a separate window instead.

The history view has:

- a **tree** tab, showing your branches and every moment on them, and a **changes** tab, listing what changed. Click a moment, or move through them with the arrow keys, to see the notebook as it was then. This is read-only: your real notebook is not touched.
- a toolbar with **Branch**, **Search** and **View**. Search finds past code, outputs and conversation text. View changes how moments are grouped and lets you highlight what differs from now.
- every change is marked with who made it: the user, AI, or unknown, when Blaym cannot tell.

## Go back and branch

While you are looking at an earlier moment, press **branch from here**, give the branch a name, and the open notebook switches to that version. Your earlier work is kept as another branch, so nothing is lost. Press **back to now** (or Escape) to leave the past moment and return to the latest state.

Switching always starts a fresh kernel. Blaym tells you, and the restart shows in the tree.

## Privacy

- Everything is stored on your computer, in the `blaym` folder inside Jupyter's data directory. Find it with `jupyter --data-dir`. Nothing is sent anywhere, and there are no accounts.
- Likely secrets (API keys, tokens, passwords, connection strings) are hidden before anything is stored, in code and outputs. Blaym finds common patterns, not everything, so do not rely on it as your only protection.
- Very large outputs keep a preview and a "truncated" marker.
- If you use Jupyter AI, note that its tool server listens on `localhost:3001` without a sign-in, so any program on your machine can use it to change notebooks. Use it only on a computer you trust.

## What it does not do

- It does not restore variables in memory. You get the notebook back and a fresh kernel, and you re-run what you need.
- It does not undo anything outside the notebook, such as database writes. Files your code writes are noticed only in folders Blaym manages; writes anywhere else are not tracked.
- It does not record the Jupyter AI chat yet. That is coming. Changes made by AI to the notebook are recorded as changes.
- Not supported yet: Jupyter's collaboration mode (Blaym says so and stays off), Classic Notebook 6, JupyterHub and remote kernels.
- Recording the conversation with AI tools that work outside Jupyter (such as Claude Code or Cursor) is not included. Changes they make to the notebook file are recorded as "changed outside Jupyter".

## Coming

- Recording the Jupyter AI chat, and retrying from an earlier prompt.
- A kernel for Go notebooks, as the optional extra `blaym-jupyter[go-kernel]`.

## Uninstall

```bash
uv pip uninstall blaym-jupyter blaym-notebook blaym-notebook-types
```

Or with pip:

```bash
pip uninstall blaym-jupyter blaym-notebook blaym-notebook-types
```

Your recorded history is not removed. To delete it, remove the `blaym` folder inside `jupyter --data-dir`.

## Troubleshoot

If the status bar item does not appear, check that the server part is enabled:

```bash
jupyter server extension list
```

`blaym_jupyter` should be listed as enabled and OK. Then check the browser part is installed:

```bash
jupyter labextension list
```

`blaym-jupyter` should be listed as enabled and OK. Restart Jupyter and reload the page after installing.

## Contributing

See the [Contributing Guide](CONTRIBUTING.md).
