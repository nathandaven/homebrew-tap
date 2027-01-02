# The release action

`.github/actions/release` is a Node 24 action that ships as one bundle, with no runtime dependencies. A GitHub runner and a Forgejo runner both run it without a registry. It takes one forge release and turns it into a pull request on this tap.

The action reads what a project published, so a GoReleaser run, a `cargo dist` run and a pnpm pack step all look the same. Nothing in it calls a build tool.

## What a run does

1. Reads `packages/<package>.json` and the ruby template it names from this tap, over the GitHub API, so no checkout is needed.
2. Turns the tag into a version and stops quietly when the tag is not a version, such as `main`. It also stops when the forge has no release behind the tag, which is what happens before a project ships its first tag.
3. Reads the release from the forge and takes the asset list from it. The forge api base is explicit, so a GitHub release and a Forgejo release go through their own endpoints and their own auth scheme.
4. Downloads the checksums file, and no platform binary. Each asset must carry a line in that file, and must agree with the digest the forge publishes when it has one. A missing asset or a disagreement stops the run before anything is written. `verify-bytes: true` adds a download and a hash of every asset. It exists for the day the checksums file is in doubt.
5. Renders the template into the path the manifest names, either `Formula/<package>.rb` or `Casks/<package>.rb`.
6. Compares the result with the file already on the tap. No difference means nothing to do. An older version than the tap carries stops the run, so a package only moves forward.
7. Rewrites the package list in `README.md`, the table between `<!-- packages:start -->` and `<!-- packages:end -->`, from every `packages/*.json` the tap holds. The install commands stay right without anyone typing them, and a tap with no readme keeps the one it has.
8. Commits to `release/<package>-<version>`, and opens a pull request, or updates the one already open on that branch. The action owns this branch and resets it to the default branch before each changed run. Put review changes in the manifest or template, not in direct commits to the release branch.
9. Turns on native squash auto-merge unless `auto-merge: false` was passed. GitHub merges once the checks pass.

## Inputs

- `package` (required) is the package to release. It names `packages/<package>.json` in the tap.
- `tag` is the release tag, such as `v0.1.7`. Leave it empty and the action reads the workflow ref name, so a release workflow only has to pass the package.
- `tap-token` (required) is what writes the branch and opens the pull request on the tap.
- `release-token` is optional. It reads the release and its checksums file when the forge requires authentication. Leave it empty for a public release.
- `tap-repository` is the tap to write to, `nathandaven/homebrew-tap` by default.
- `auto-merge` turns on native squash auto-merge, `true` by default. Pass `false` to review and merge by hand.
- `verify-bytes` downloads and hashes every asset, `false` by default. A default run pulls no binary.

## Outputs

- `version` is the version written to the formula or cask. It stays empty when the tag was not a version, or when the forge had no release for it. A check against it tells a skip from a failure.
- `changed` is `true` when the tap file changed and a pull request is open.
- `pull-request-url` is the pull request carrying the change. It is empty when nothing changed, or when the changed file has no open pull request yet.

## Permissions

`tap-token` needs Contents: read and write and Pull requests: read and write on this tap. It also needs Administration: read, because the branch protection lookup answers 403 without it. A classic token takes `repo`.

Two settings are read first. The repository must allow auto-merge under Settings, General, Pull requests, and `main` must require exactly the `action` and `formula` checks. Either one missing stops the run early. A repeated run leaves an enabled pull request alone.

The fallback is narrow. Only the `Pull request is in clean status` answer, which GitHub sometimes sends with the prefix doubled, sends the run to `PUT /repos/<owner>/<repo>/pulls/<number>/merge` with `merge_method: squash` and the same headline and body. Branch protection still applies there. Any other refusal stays fatal, and the log names `already`, `enabled` or `merged`.

`release-token` only reads. On GitHub, pass the workflow's own `GITHUB_TOKEN` with `permissions: contents: read`, and pass nothing at all for a public repository. On Forgejo, make a token with `read:repository` on the release repository and keep it in that project's secrets.

The calling workflow itself needs only `contents: read`, for its own checkout. Nothing in the action writes to the calling repository.

## Importing it from GitHub

```yaml
name: release

on:
  push:
    tags: ["v*"]

permissions:
  contents: read

jobs:
  tap:
    runs-on: ubuntu-latest
    steps:
      - uses: nathandaven/homebrew-tap/.github/actions/release@main
        with:
          package: go-template
          tag: ${{ github.ref_name }}
          tap-token: ${{ secrets.HOMEBREW_TAP_TOKEN }}
          release-token: ${{ secrets.GITHUB_TOKEN }}
```

## Importing it from Forgejo

A Forgejo runner does not resolve a bare `owner/repo@ref` to GitHub, so the action comes in by its full url. Everything else is the same.

```yaml
name: release

on:
  push:
    tags: ["v*"]

jobs:
  tap:
    runs-on: ubuntu-latest
    steps:
      - uses: https://github.com/nathandaven/homebrew-tap/.github/actions/release@main
        with:
          package: go-template
          tag: ${{ github.ref_name }}
          tap-token: ${{ secrets.HOMEBREW_TAP_TOKEN }}
          release-token: ${{ secrets.GITEA_TOKEN }}
```

## Workflow examples for each build system

The call is the same in every case, because only the manifest knows how the assets are named:

```yaml
- name: publish the tap formula
  uses: https://github.com/nathandaven/homebrew-tap/.github/actions/release@main
  with:
    package: glowstone
    tag: ${{ github.ref_name }}
    tap-token: ${{ secrets.HOMEBREW_TAP_TOKEN }}
    release-token: ${{ secrets.GITEA_TOKEN }}
```

What changes per build system is the manifest, and only the two lines that name the checksums file and the assets:

- GoReleaser publishes `checksums.txt` and `project_0.1.7_darwin_arm64.tar.gz`, so the pattern carries `{version}` and the goos and goarch spelling.
- A Rust project that publishes through `cargo dist` or an xtask script writes `<name>.sha256` and names its archives after the target triple, such as `grexp-aarch64-apple-darwin.tar.gz`. The pattern carries no version.
- A Node project that packs a binary through pnpm names its assets as its pack script says. Record those names in the manifest once and keep them stable.

The action never runs the build tool. It reads the release the tool already published, so an adoption is a manifest and three workflow lines.

## The package manifest

`packages/<package>.json` says where the release lives and what the tap file needs:

- `package` must match the file name.
- `kind` is `formula` or `cask`, which is what the pull request body calls the file. The manifest still names the exact path, so the two cannot drift.
- `description`, `homepage` and `license` go into the tap file, and `bin` too for a formula. The action checks the description the way `brew audit` does: a capital first, and 80 characters at most. A formula must carry a `bin`, and a cask must not.
- `bin` is one name or a list, for a project that ships a client and a daemon. The template reads `{{bin}}` for the first name, and `{{bins}}` for the whole argument list, already quoted. So `bin.install {{bins}}` writes `bin.install "sapphire", "sapphired"`. A name is letters, digits or one of `.`, `-`, `_`, `+`.
- `target.path` is the file to write, and `target.template` is the file to render. `target.class` is the Ruby class name, which a formula needs and a cask does not.
- `release.forge` is `github` or `forgejo`. `release.host` is the forge base url, which the action only needs for Forgejo. `release.owner` and `release.repo` name the source repository.
- `release.token-env` is the environment variable name a private release reads its download token from. It reaches the template as `{{token-env}}`, so one template serves a Forgejo release and a public GitHub one.
- `assets.checksums` is the checksums file name, and `assets.platforms` maps a template key to an asset name pattern. The pattern takes `{version}`. A single universal build uses one key, such as `universal`.

`packages/<package>.rb.template` is the tap file, with `{{ }}` placeholders for the values above. Each platform key becomes `{{url.<key>}}`, `{{sha256.<key>}}` and `{{asset.<key>}}`. A cask reads `{{cask-url.<key>}}` too: a cask url has to carry `#{version}` where the version was, because `brew audit` reads a url without it as one that never changes and refuses a sha256 for it. So a cask writes `url "{{cask-url.universal}}"` and a formula writes `url "{{url.macos_arm64}}"`. The renderer stops on a placeholder it has no value for, so a file never goes out with a blank in it.

A formula that installs more than one binary writes `bin.install {{bins}}`. Its test block names the first one with `{{bin}}`, so a short template still has a single name to assert on.

Install and uninstall logic lives in the template, because it is the one part that differs by project. A formula template carries `def install` and a `test do` block. A cask template carries `app`, and its `uninstall` and `zap` blocks.

## The local cli

`src/cli.ts` does the same work against the checkout you are standing in. It never pushes, never opens a pull request, and never turns on auto-merge.

```bash
cd .github/actions/release
node src/cli.ts --package go-template --tag v0.1.7 --print
node src/cli.ts --package go-template --tag v0.1.7 --check
node src/cli.ts --package go-template --tag v0.1.7 --write
```

`--print` writes the rendered file to stdout. `--check` exits 1 on drift. `--write` updates the file. `--verify-bytes` adds the asset download and hash. The token comes from `RELEASE_TOKEN`, or `HOMEBREW_FORGEJO_TOKEN` when that is the only one set. Pass it through the environment, never on the command line.

```bash
node src/cli.ts --readme --print
node src/cli.ts --readme --check
node src/cli.ts --readme --write
```

`--readme` works on the package list instead of one package. It reads every manifest, renders the table, and leaves the rest of `README.md` alone. `--tap-name` names the tap the install commands spell out, `nathandaven/tap` by default. CI runs the `--check` form, so a manifest whose row never reached the readme fails the pull request.

## Working on the action

Node 24 runs the TypeScript source directly, so the runner needs no install or build step. pnpm is the package manager for development.

```bash
cd .github/actions/release
pnpm install
pnpm typecheck
pnpm test
```

CI invokes the action from source before it installs dependencies. It then runs the typecheck and tests on Node 24. The cli tests execute `src/cli.ts` directly.

## Tests

```bash
cd .github/actions/release
pnpm test
```

The tests run against mock HTTP services on loopback, so they never reach a forge and never touch a branch or a pull request. Three fixture packages show the action is not tied to one language. One is a Rust release named after its target triple, one is a Node release from a GitHub release, and one is a Rust cask.
