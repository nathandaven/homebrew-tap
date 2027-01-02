# homebrew-tap

this repo hold all of my released applications as taps. note that while this is a public tap, most of my applications are on local infra.

## Install

trust: 

```bash
brew tap nathandaven/tap
brew trust nathandaven/tap
```

Install something:

```bash
brew install nathandaven/tap/<package>
```

as I said, anything from forgejo needs a read token (`read:repository`), and to have access to the network. needed for `brew upgrade` of this tap also.

```bash
export HOMEBREW_FORGEJO_TOKEN=...
```

## Packages

<!-- packages:start -->
| package | what it does | install |
| --- | --- | --- |
| [clout](https://git.daven.cc/nathan/clout) | Count the commits and stats your forges report for your profile | `brew install nathandaven/tap/clout` |
| [freakbob](https://git.daven.cc/nathan/freakbob) | Terminal agent in Go, with its behaviour written in Lua | `brew install nathandaven/tap/freakbob` |
| [frypan](https://git.daven.cc/nathan/frypan) | Clipboard history and app launcher from the terminal | `brew install nathandaven/tap/frypan` |
| [frypan-app](https://git.daven.cc/nathan/frypan) | Spotlight-style launcher in the menu bar, on alt+space | `brew install --cask nathandaven/tap/frypan-app` |
| [glowstone](https://git.daven.cc/nathan/glowstone) | Obsidian-compatible vault client in the terminal | `brew install nathandaven/tap/glowstone` |
| [glowstone-app](https://git.daven.cc/nathan/glowstone) | Obsidian-compatible vault client with a Zed-style window | `brew install --cask nathandaven/tap/glowstone-app` |
| [go-template](https://git.daven.cc/nathan/go-template) | Starting point for a cobra command-line app | `brew install nathandaven/tap/go-template` |
| [sapphire](https://git.daven.cc/nathan/sapphire) | Local daemon and dashboard for tickets, pull requests and agents | `brew install nathandaven/tap/sapphire` |
| [slice](https://git.daven.cc/nathan/slice) | Git worktree manager built around slices | `brew install nathandaven/tap/slice` |
| [tinter](https://git.daven.cc/nathan/tinter) | Theme manager and generator for tinted themes | `brew install nathandaven/tap/tinter` |
| [tmux-status-line](https://git.daven.cc/nathan/tmux-status-line) | Every tmux status line segment in one binary | `brew install nathandaven/tap/tmux-status-line` |
<!-- packages:end -->

## Development

- [`docs/adding-a-package.md`](docs/adding-a-package.md); how a new formula or cask is added and its checks
- [`docs/release-action.md`](docs/release-action.md); action that is used by the applications' repos for release
- [GoReleaser documentation](https://goreleaser.com/customization/builds/builders/): goreleaser is the recommended standard for releasing, supports go, rust, node, python, etc.

