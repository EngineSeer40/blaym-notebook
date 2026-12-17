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

- Minor fix to overlapping icon behaviour in Tree view.
- Updated readme with screenshots

## 0.1.0a3

- Plotly charts are now drawn in history.
- "Open the Blaym demo" opens a ready-made demo history.
- Optional Go kernel recorder on Linux, installed with `blaym-jupyter[go-kernel]`.
- The history view and the Extension Manager entry show the Blaym version and the Go kernel status.

## 0.1.0a4

- A notebook keeps its history when it is renamed in JupyterLab, opened from another start folder, or moved outside Jupyter (its old file gone). A copy starts its own history.
- When Blaym cannot tell which history a notebook belongs to, the history view's toolbar shows a **History** section with **Bind records**: bind to a history, duplicate it, or start fresh, each confirmed.
- Only one tab records a notebook. Another tab shows "recording in another tab" and takes over when the first tab closes. The "record here" button is removed.
- Closing a notebook's tab releases it at once, so reopening it records straight away.
- Switching branches from the history window asks about unsaved changes in that window.
- Reloading an older notebook (before nbformat 4.5) no longer shows every cell as replaced.
- After a page reload, the history view opens on the notebook's own branch (it used to show the first branch, and offered to switch to the branch already in use).
- The history view's conversation placeholder now says "coming in 0.1.0".
- Buttons in the history view have a new look: bright text on a raised surface, a hover state, a tinted "on" state, and a tooltip on every button.
- The history opened in a separate browser window now uses JupyterLab's theme colours, as the panel does.

Known issues:

- If a notebook's file is moved outside Jupyter while its tab is open, the moved notebook may show "recording in another tab" until the page is reloaded.
- Plotly outputs are stored without the PNG copy JupyterLab adds in the page; history still draws the chart.
- Right after a change made outside Jupyter, the history briefly shows the page's older version.

## 0.1.0

First release.

- Jupyter AI chats are recorded with the notebook's history: prompts, replies and tool calls, with secrets hidden, once a chat touches a notebook that is recording.
- AI edits made through JupyterLab are marked as the AI's; typed edits and runs are marked as the user's.
- A **Prompts** tab ties each prompt to the code it changed and the runs that followed; the conversation and the notebook view move to a prompt together.
- **Changes** lists only what changed what the notebook shows. **To Present** returns to the latest state from any tab. Up and Down move between prompts; Left and Right switch tabs.
- A flatter look that follows JupyterLab, with a highlight colour setting.
- Plotly charts saved as HTML are drawn in history.
- Hardening: notebook paths stay inside the Jupyter folder, chat files over 64 MiB or behind a link are skipped, export never writes through a link, and stored outputs are never served as a page.
- The Go kernel wrapper is supported (optional, Linux x86_64).

Known issues:

- If a notebook's file is moved outside Jupyter while its tab is open, the moved notebook may show "recording in another tab" until the page is reloaded.
- Plotly outputs are stored without the PNG copy JupyterLab adds in the page; history still draws the chart.
- Right after a change made outside Jupyter, the history briefly shows the page's older version.
- Small outputs come back simplified after a branch switch (a stream as plain output, an error as one line).

## 0.1.1

- Chats from Jupyter AI 3.3.0 are now recorded with their tool calls. 0.1.0 could not read them: it recorded such a chat only if the notebook was attached to it.
- Cells the AI adds now link to the prompt that asked for them.
- Tested with Jupyter AI 3.2.0 and 3.3.0.
