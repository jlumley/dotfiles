# dotfiles
A place to store all configs

Each folder holds one tool's config and an `install` script that symlinks it into `$HOME`,
so edits to the live files show up here as git changes. Existing regular files are moved
aside to `<file>.pre-dotfiles` first.

| Folder | Installs |
|---|---|
| `zsh` | `~/.zshrc`, `~/.zprofile`, `~/.zshenv` |
| `bash` | `~/.bashrc` |
| `starship` | `~/.config/starship.toml` (default prompt in Everforest colours) |
| `kitty` | `~/.config/kitty/kitty.conf`, `everforest.conf` (kitty only launches herdr) |
| `herdr` | `~/.config/herdr/config.toml` |
| `omp` | `~/.omp/agent/extensions/herdr-omp-task.ts` (omp session names in herdr's sidebar) |
| `nvim` | `~/.config/nvim` → `nvim/nvim` (Neovim config, merged from jlumley/nvim with its history); installs the latest stable Neovim when it is missing, `bash nvim/install --update` reinstalls it |
| `tmux` | `~/.tmux.conf` and tpm, only if missing |
| `bin` | scripts linked into `~/.local/bin`: `dots` |

Install everything from the repo root:

```sh
./install
```

Or one tool: `bash herdr/install`.

## dots

`dots` runs git for this repo from any directory.

```sh
dots                      # branch, unpushed commits and uncommitted files
dots commit "message"     # commit everything that changed, then push
dots push                 # push unpushed commits
dots pull                 # fast-forward from GitHub (e.g. on another machine)
```
