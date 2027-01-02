# homebrew-tap

Every formula and cask I ship, whether its release lives on a private Forgejo or on GitHub.

## Install

```bash
brew tap nathandaven/tap
brew trust nathandaven/tap
```

Homebrew loads nothing from a third-party tap before it is trusted, so `brew trust` comes first. Reaching a package by its full name skips the tap step and trusts that one package on the way:

```bash
brew install nathandaven/tap/<package>
```

A package built from a private Forgejo release reads a token when it downloads, so export one with `read:repository` on that repository before the install:

```bash
export HOMEBREW_FORGEJO_TOKEN=...
```

A `brew upgrade` needs the variable in that shell too.

## Packages

<!-- packages:start -->
| package | what it does | install |
| --- | --- | --- |
| [clout](https://git.daven.cc/nathan/clout) | Count the commits and stats your forges report for your profile | `brew install nathandaven/tap/clout` |
| [freakbob](https://git.daven.cc/nathan/freakbob) | Terminal agent in Go, with its behaviour written in Lua | `brew install nathandaven/tap/freakbob` |
| [frypan](https://git.daven.cc/nathan/frypan) | Launcher and clipboard tool on the command line | `brew install nathandaven/tap/frypan` |
| [frypan-app](https://git.daven.cc/nathan/frypan) | Spotlight-style launcher in the menu bar, on alt+space | `brew install --cask nathandaven/tap/frypan-app` |
| [glowstone](https://git.daven.cc/nathan/glowstone) | Obsidian-compatible vault client on the command line | `brew install nathandaven/tap/glowstone` |
| [glowstone-app](https://git.daven.cc/nathan/glowstone) | Obsidian-compatible vault client with a Zed-style window | `brew install --cask nathandaven/tap/glowstone-app` |
| [go-template](https://git.daven.cc/nathan/go-template) | Starting point for a cobra command-line app | `brew install nathandaven/tap/go-template` |
| [sapphire](https://git.daven.cc/nathan/sapphire) | Local daemon and dashboard for tickets, pull requests and agents | `brew install nathandaven/tap/sapphire` |
| [slice](https://git.daven.cc/nathan/slice) | Git worktree manager built around slices | `brew install nathandaven/tap/slice` |
| [tinter](https://git.daven.cc/nathan/tinter) | Theme manager and generator for tinted themes | `brew install nathandaven/tap/tinter` |
| [tmux-status-line](https://git.daven.cc/nathan/tmux-status-line) | Every tmux status line segment in one binary | `brew install nathandaven/tap/tmux-status-line` |
<!-- packages:end -->

Each row comes from `packages/<package>.json`, and a release rewrites the list above. Change a manifest rather than this file.

## Working on the tap

- [`docs/adding-a-package.md`](docs/adding-a-package.md) is how a new formula or cask gets here, and the checks to run before you push.
- [`docs/release-action.md`](docs/release-action.md) is the action that turns a forge release into the pull request behind each bump.
