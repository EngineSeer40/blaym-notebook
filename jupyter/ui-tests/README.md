# Galata scenarios

End-to-end tests in a real JupyterLab.

## Setup

```sh
uv sync                                   # repo root: the .venv with jupyter lab
cd jupyter/ui-tests && jlpm install       # galata and playwright
npx playwright install chromium           # the browser
```

`BLAYM_CHROMIUM=<path>` is optional: it points the run at another Chromium executable.

## Run

```sh
jupyter/ui-tests/run-galata.sh                       # the default run: recording and branching
BLAYM_SPEC=binding jupyter/ui-tests/run-galata.sh    # one spec, by name
BLAYM_KEEP=1 jupyter/ui-tests/run-galata.sh          # keep the temporary server folder and results
```

The script builds the extension, starts its own server in a temporary folder (its own Jupyter data dir and Blaym store) and stops it afterwards.

| Spec                         | Covers                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `tests/recording.spec.ts`    | Edits, runs, rename, an outside edit and a restart; the stored history must equal what JupyterLab held at every step |
| `tests/branching.spec.ts`    | The history viewer walked point by point, then branch, switch, search, rename and a restart on a branch              |
| `tests/binding.spec.ts`      | Binding a notebook, its copy and a look-alike to their histories                                                     |
| `tests/authors.spec.ts`      | Three light author checks (person and AI marks)                                                                      |
| `tests/cross-editor.spec.ts` | Not a test: writes the JupyterLab fixture for the cross-editor check (`BLAYM_EXPORT=1 BLAYM_SPEC=cross-editor`)      |

Shared code: `tests/helpers.ts` and `tests/ghost-check.ts`.

Each scenario sets `kernels: null, sessions: null`: Galata otherwise answers kernel and session requests itself, and JupyterLab never leaves "starting" after a restart. Differences are collected and checked once at the end of a scenario, so one difference never hides the rest.
