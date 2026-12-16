# vscode

VS Code support for Blaym is coming and is not released yet. This folder holds the extension's work so far.

For contributors: the extension starts the standalone service (`vscode/python/blaym_vscode`), records notebook changes through the shared core (`core/ts/src/recording`, compiled in by relative import so the output is CommonJS) and shows a status item and the command "Blaym: record this notebook".

Build with `yarn build` in `vscode/`. The setting `blaym.servicePython` names the interpreter for the service; when it is empty the repository's `.venv` (at the repo root) is used, which suits development only.
