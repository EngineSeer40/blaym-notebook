# Contributing

## Set up

Clone `blaym-notebook` and `blaym-notebook-types` side by side. The uv sources and `uv.lock` expect the types package at `../blaym-notebook-types`.

```bash
git clone https://github.com/EngineSeer40/blaym-notebook
git clone https://github.com/EngineSeer40/blaym-notebook-types
cd blaym-notebook-types && npm ci && npx tsc && cd ..

cd blaym-notebook
uv sync              # the .venv with Jupyter and the dev tools
uv run jlpm install  # the JavaScript packages (needs Node.js 22)
```

## Run a development JupyterLab

From the repo root, with the `.venv` active (`source .venv/bin/activate`):

```bash
(cd core/ts && npx tsc && node scripts/build-viewer.js)                          # the viewer page
(cd jupyter && npx tsc --sourceMap && jupyter-builder build --development True .)  # the extension
(cd jupyter && jupyter labextension develop --overwrite .)                        # once: links the build into the .venv
jupyter lab --ServerApp.jpserver_extensions="{'blaym_jupyter': True}"
```

After a rebuild, stop any running Jupyter server first and hard-reload the browser tab.

## Tests and checks

```bash
uv run pytest -q                   # Python
(cd core/ts && npx jest)           # core TypeScript
(cd jupyter && npx jest)           # JupyterLab extension
uv run ruff check                  # Python lint
(cd jupyter && uv run jlpm lint:check)   # extension lint
```

End-to-end tests in a real JupyterLab (Galata) are described in [jupyter/ui-tests/README.md](jupyter/ui-tests/README.md).

## Go kernel wrapper

`ci/build-go-kernel.sh [OUTDIR]` builds the `blaym-kernel` wheel (needs Go). The code is in `go-kernel/`.

## Releases

See [jupyter/RELEASE.md](jupyter/RELEASE.md).
