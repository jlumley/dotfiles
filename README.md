# nvim

My personal Neovim configuration, based on [kickstart.nvim](https://github.com/nvim-lua/kickstart.nvim).

## Setup

This config lives in [jlumley/dotfiles](https://github.com/jlumley/dotfiles) under
`nvim/nvim`. From a dotfiles checkout, `bash nvim/install` links it to `~/.config/nvim`
and, when Neovim is missing, installs the latest stable release and its dependencies
(`bash nvim/install --update` reinstalls Neovim). The dotfiles `./install` runs it too.

## Requirements

- `git`, `make`, `unzip`, a C compiler (`gcc`)
- [ripgrep](https://github.com/BurntSushi/ripgrep)
- A clipboard tool (xclip/xsel on Linux)
- A [Nerd Font](https://www.nerdfonts.com/) (optional, for icons - set `vim.g.have_nerd_font` in `init.lua`)

`nvim/install` installs git, make and ripgrep (plus unzip and gcc on Debian) along with Neovim.

## Usage

```sh
nvim
```

Plugins install automatically on first launch via [lazy.nvim](https://lazy.folke.io/).
Run `:Lazy` to check plugin status, `:checkhealth` to verify your setup.

See `init.lua` for the full configuration and inline documentation.
