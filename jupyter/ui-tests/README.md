# Galata scenarios

The whole test landscape (every layer, triage, known gaps): `docs/test-architecture.md`; what changed on 2026-12-06 and the mapping from the old scenario: `docs/findings/s8d-findings.md`.

Three scenarios in a real JupyterLab, fully offline, about one minute in all:

- `tests/recording.spec.ts`: real edits, runs, rename, outside edit and restart on a new notebook; after each action a snap, and at the end the stored history at every snap must equal what JupyterLab (or the file) held then, outputs included.
- `tests/binding.spec.ts`: the bind flow with a real kernel: a recorded notebook, its copy opened and recorded, a never-recorded notebook with the same cells; History offers the original and never the 0-event one; Bind (Duplicate), Yes; the copy keeps recording and a new edit reaches the stored history. Freeze guard: the page answers within 5 s after every click, every API request within 2 s.
- `tests/branching.spec.ts`: the viewer walked point by point in the tree and the changes list on each branch (the ghost book must equal the stored state at every point), an image, a run and a move checked in the ghost book, then branch from here, switch, Cancel with unsaved edits, search, branch rename and a restart on a branch.

Shared code: `tests/helpers.ts` (JupyterLab actions, service reads, `snap`, `verifyAll`, viewer steps) and `tests/ghost-check.ts` (reading the model, the file and the ghost book; comparisons).

## Run

```sh
jupyter/ui-tests/run-galata.sh                       # both scenarios
BLAYM_SPEC=recording jupyter/ui-tests/run-galata.sh  # one of them
BLAYM_KEEP=1 jupyter/ui-tests/run-galata.sh          # keep the temporary server folder and results
```

The script builds the extension, starts its own server in a temporary folder and stops it afterwards. `cross-editor.spec.ts` runs only when named (`BLAYM_SPEC=cross-editor`).

## Two things to know

- Each scenario sets `kernels: null, sessions: null`: Galata otherwise answers kernel and session POSTs itself with 201, restarts included, and JupyterLab then never leaves "starting" after a restart (found 2026-12-06, `probes/restart-ab/server-vs-page.spec.ts`).
- Differences are collected and checked once at the end of a scenario, so one difference never hides the rest. Every click and fill fails after 15 s rather than waiting for the test timeout.
