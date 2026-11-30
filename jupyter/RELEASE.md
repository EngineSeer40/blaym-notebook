# Making a release

Three packages are published to PyPI: `blaym-notebook-types`, `blaym-notebook` and `blaym-jupyter`. Users install only `blaym-jupyter`, which pulls in the other two. The browser part ships prebuilt inside the `blaym-jupyter` wheel; nothing is published to npm.

1. Update the version (`jupyter/package.json` for `blaym-jupyter`, and the `pyproject.toml` of the other two) and `jupyter/CHANGELOG.md`.
2. Build everything into `dist/`:

   ```bash
   scripts/release/build.sh
   ```

3. Check that the wheels install cleanly in a fresh environment:

   ```bash
   scripts/release/install-check.sh
   ```

4. Tag and push in this order:
   1. In the `blaym-notebook-types` repo, tag `v<version>` and push the tag. Its `release.yml` publishes `blaym-notebook-types`.
   2. Once that is on PyPI, tag `v<version>` in this repo and push the tag. `release.yml` here builds and publishes `blaym-notebook` and `blaym-jupyter` (not the types package).

   `ci.yml` in each repo runs the tests and the build on every push and pull request.

## One-time setup: trusted publishing

For each of the three PyPI projects, open the project on pypi.org, go to Publishing, and add a trusted publisher with:

- the GitHub repository that holds the code (`EngineSeer40/blaym-notebook-types` for the types package, `EngineSeer40/blaym-notebook` for the other two),
- the workflow file name (`release.yml`),
- the environment name (`pypi`).

No PyPI token is stored in GitHub. Create the `pypi` environment in the repository settings and, if you like, require approval for it.
