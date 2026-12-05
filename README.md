# dotfiles
A place to store all configs

Each folder holds one tool's config and an `install` script that symlinks it into `$HOME`,
so edits to the live files show up here as git changes. Existing regular files are moved
aside to `<file>.pre-dotfiles` first.

| Folder | Installs |
|---|---|
| `zsh` | `~/.zshrc` |
| `bash` | `~/.bashrc` |
| `kitty` | `~/.config/kitty/kitty.conf`, `everforest.conf` (kitty only launches herdr) |
| `herdr` | `~/.config/herdr/config.toml` |
| `omp` | `~/.omp/agent/extensions/herdr-omp-task.ts` (omp session names in herdr's sidebar) |
| `nvim` | clones [jlumley/nvim](https://github.com/jlumley/nvim) to `~/.config/nvim` if it is missing; an existing config is never touched |
| `tmux` | `~/.tmux.conf` and tpm, only if missing |

Install everything from the repo root:

```sh
./install
```

Or one tool: `bash herdr/install`.
