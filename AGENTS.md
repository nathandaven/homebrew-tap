# Agents

Notes for anyone, or any model, working in this repo. Read this before you change a file.

## What this is

The central tap. Formulas and casks here install private Forgejo releases and public GitHub releases. One action turns a forge release into a tap pull request, so no version is ever typed by hand.

## Layout

- `Formula/` and `Casks/` hold the rendered files. Never edit one by hand, because the next release overwrites it.
- `README.md` keeps its package list between `<!-- packages:start -->` and `<!-- packages:end -->`. A release rewrites that table from `packages/*.json`, and CI fails when it drifts, so change a manifest and run `node .github/actions/release/src/cli.ts --readme --write --root .`.
- `packages/<name>.json` is the manifest for one package: where its release lives, what its assets are called, and the facts the tap file needs.
- `packages/<name>.rb.template` is the formula or cask for that package, with `{{ }}` placeholders the action fills in.
- `.github/actions/release/src` is the action and its local cli, in TypeScript run directly by Node 24. No generated bundle is committed.
- `.github/actions/release/test` runs on `node:test` against mock http services, with fixture packages under `test/fixtures/`.

## Adding a package

Add `packages/<name>.json` and `packages/<name>.rb.template`, then render the first tap file with the cli. [`docs/adding-a-package.md`](docs/adding-a-package.md) is the walkthrough:

```bash
cd .github/actions/release
RELEASE_TOKEN=... node src/cli.ts --package <name> --tag v<version> --write
```

Set `kind` to `formula` or `cask`, and point `target.path` at `Formula/<name>.rb` or `Casks/<name>.rb` to match. The manifest's `release.forge` takes `forgejo` or `github`. A private release needs a token in the download headers, which the template reads from the environment variable the manifest names.

Nothing here runs a build tool. The action reads the assets a project published, so a Rust, Go, or Node project only needs its asset names in the manifest.

The readme is generated too. The action rewrites the package table on every changed release, so the install commands and the tap never disagree, and `ci` runs the cli with `--readme --check` to catch a manifest that never reached it.

## Checks

Run these before you push. They are the same ones CI runs.

```bash
cd .github/actions/release
pnpm install
pnpm typecheck
pnpm test
cd ../../..
ruby -c Formula/*.rb Casks/*.rb
brew tap nathandaven/tap "$PWD"
brew trust nathandaven/tap
brew style nathandaven/tap
brew audit --strict nathandaven/tap/<name>
```

`brew style` on a loose formula reports two cops the tap config excludes. Run it against the tap once the formula is in place. On its own, ignore `Style/Documentation` and `Style/FrozenStringLiteralComment`.

Every download url here is a release asset, so a livecheck cannot point at one. The formula names the git remote as its `head` and reads tags from that symbol instead, which keeps both the livecheck and the style cops happy.

## Rules

- Hashes come from the release. Never invent one, and never hand-edit a `sha256` line. A default run downloads no binary, so only `verify-bytes: true` hashes bytes.
- The version is the tag with the `v` dropped, and it only moves forward. The action refuses a downgrade.
- Keep the action free of runtime dependencies, so a Forgejo runner needs no registry. pnpm only, never npm or npx.
- Install and uninstall logic belongs in the template, because it is the part that differs by project.
- Native squash auto-merge is on by default, so GitHub merges once `action` and `formula` pass. A clean pull request is squashed directly. `auto-merge: false` keeps the review step.
- `main` must require those two checks, and the repository must allow auto-merge. Both are read before the pull request opens.
- Release branches belong to the action. It resets them to `main`, so review edits belong in the manifest or template.
- Tokens stay in the environment. Never print one, and never write one into a fixture. The tap token needs Administration: read.
