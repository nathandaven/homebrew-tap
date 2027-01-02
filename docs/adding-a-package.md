# Adding a package

Two files put a package on the tap. `packages/<name>.json` says where its release lives, and `packages/<name>.rb.template` is the formula or cask that renders out of it. [`release-action.md`](release-action.md) describes every manifest key.

Start from a package that already works and change the values. A formula and a cask differ in the tap file, so copy one of each: `packages/clout.json` for a formula, `packages/frypan-app.json` for a cask.

## Name the assets the project publishes

The manifest lists them, and the release has to carry all of them. A GoReleaser project names archives `<project>_<version>_<os>_<arch>.tar.gz` with a `checksums.txt` beside them. A `cargo dist` project names them after the target triple. Whatever the pattern, it goes into `assets.platforms`, with `{version}` standing in for the version.

The version comes from the tag with its `v` dropped, and it only moves forward. A tag that is not a version, or a version with no release behind it, is a skip rather than a failure, so a project can land its manifest before it ships.

## Render the first file

The action reads the tap over the API, but a local run works on the checkout you are in, which is the quick way to check a template:

```bash
cd .github/actions/release
pnpm install
RELEASE_TOKEN=... node src/cli.ts --package <name> --tag v<version> --print
```

`--print` shows the file, `--check` exits 1 on drift, and `--write` puts it in `Formula/` or `Casks/`. Node 24 runs the TypeScript source directly, so there is nothing to build.

Run `--readme --write` after the first render, or the new package has no row in the readme.

## Checks before a push

```bash
cd .github/actions/release
pnpm typecheck
pnpm test
cd ../../..
ruby -c Formula/*.rb Casks/*.rb
brew tap nathandaven/tap "$PWD"
brew trust nathandaven/tap
brew style nathandaven/tap
brew audit --strict nathandaven/tap/<name>
```

`brew style` against the whole tap is the useful form, because the tap config excludes two cops a loose formula reports: `Style/Documentation`, and `Style/FrozenStringLiteralComment`. On a formula of its own, ignore those two.

`brew audit --strict` wants a livecheck. Every url in a tap file here is a release asset, so the livecheck names the git remote under `head` and reads tags from that symbol instead.

## Let the first release write the file

A `sha256` line comes from a release, so the tap file lands with the first pull request the action opens. Drop the template and the manifest as a pull request, tag the project, and the action fills in the digests, writes the file, refreshes the readme, and opens the bump.
