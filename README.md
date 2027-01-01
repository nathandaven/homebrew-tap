# homebrew-tap

The central tap for every nathan release: private Forgejo builds at [git.daven.cc](https://git.daven.cc) and public GitHub ones, as formulas and as casks.

## Install a formula

```bash
brew tap nathandaven/tap
brew trust nathandaven/tap
brew install go-template
```

A third-party tap has to be trusted before Homebrew 7 loads a formula from it, so `brew trust` comes before the install. Name one formula to trust it alone:

```bash
brew trust --formula nathandaven/tap/go-template
```

Or reach the formula without tapping at all, which trusts it on the way:

```bash
brew install nathandaven/tap/go-template
```

A cask works the same way, with `--cask` on the trust and install lines:

```bash
brew trust --cask nathandaven/tap/grexp-app
brew install --cask nathandaven/tap/grexp-app
```

## Private Forgejo releases

A formula built from a private Forgejo release sends a token in its download headers, so `brew` needs one before it fetches anything. Make a Forgejo token with `read:repository` on the release repository, then export it:

```bash
export HOMEBREW_FORGEJO_TOKEN=...
brew install go-template
```

Homebrew reads the variable at download time, so a `brew upgrade` needs it exported in that shell too. Without it the forge returns a login page or an authentication error, and the download stops. Keep the token out of your shell history by reading it from a file or a secret manager.

## Releases without hand editing

`.github/actions/release` turns a forge release into a pull request on this tap. It reads `packages/<package>.json`, downloads the release assets, checks each one against the release checksums, renders `packages/<package>.rb.template` into a formula or a cask, and opens a pull request. A repeated run reuses the same branch and pull request. The action resets that branch to `main` before writing, so review changes belong in the manifest or template.

It turns on GitHub native squash auto-merge by default, and GitHub merges once branch protection reports the `action` and `formula` checks green. Pass `auto-merge: false` to review by hand.

That needs auto-merge turned on under Settings, General, Pull requests. The `tap-token` needs Contents: read and write, Pull requests: read and write, and Administration: read for the protection lookup.

It reads published assets only, so it works the same for a GoReleaser project, a Rust `cargo dist` project and a Node/pnpm project. Nothing in it runs your build tool.

```yaml
- uses: nathandaven/homebrew-tap/.github/actions/release@main
  with:
    package: go-template
    tag: ${{ github.ref_name }}
    tap-token: ${{ secrets.HOMEBREW_TAP_TOKEN }}
    release-token: ${{ secrets.GITHUB_TOKEN }}
```

Forgejo calls the same action by its full url, because a Forgejo runner does not resolve a bare `owner/repo@ref` to GitHub:

```yaml
- uses: https://github.com/nathandaven/homebrew-tap/.github/actions/release@main
  with:
    package: go-template
    tag: ${{ github.ref_name }}
    tap-token: ${{ secrets.HOMEBREW_TAP_TOKEN }}
    release-token: ${{ secrets.GITEA_TOKEN }}
```

[`docs/release-action.md`](docs/release-action.md) covers every input, every output, the token permissions each one needs, a workflow example per build system, and the local cli.

## Adding a package

Write `packages/<name>.json` and `packages/<name>.rb.template`, then render the first formula or cask from this checkout:

```bash
cd .github/actions/release
pnpm install
pnpm build
RELEASE_TOKEN=... node dist/cli.js --package <name> --tag v<version> --write
```

The action source is TypeScript on Node 24, bundled into `dist/` by esbuild. Run `pnpm typecheck` and `pnpm test` before you push, and `pnpm build` after any source change so the committed bundle matches.
