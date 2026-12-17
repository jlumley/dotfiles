# dotfiles

My shell, terminal and editor setup for macOS and Debian: zsh with Starship, kitty running
herdr (a terminal workspace manager for coding agents), and Neovim. Everything uses the
[Everforest](https://github.com/sainnhe/everforest) dark colour scheme.

## Install

```sh
git clone git@github.com:jlumley/dotfiles.git ~/dotfiles
cd ~/dotfiles
./install            # every folder that has an install script
bash herdr/install   # or one tool
```

Each folder holds one tool's config and an `install` script, run from the repo root, that
symlinks the config into `$HOME`. Because the live files are symlinks, edits to them (by
hand, or by a tool such as herdr's settings screen) show up here as git changes. An
existing regular file is moved aside to `<file>.pre-dotfiles` before it is replaced.

| Folder | Installs |
|---|---|
| `zsh` | `~/.zshrc`, `~/.zprofile`, `~/.zshenv` (which also sources an untracked `~/.zshenv.local` for per-machine settings) |
| `bash` | `~/.bashrc` |
| `git` | `~/.config/git/config` (name, email, editor, default branch) and `~/.config/git/ignore` |
| `starship` | `~/.config/starship.toml`: the default prompt in Everforest colours |
| `kitty` | `~/.config/kitty/kitty.conf`, `everforest.conf`: kitty opens a plain login shell; run `herdr-attach` for herdr |
| `herdr` | `~/.config/herdr/config.toml`; on macOS also builds `herdr/now-playing` and links `herdr-now-playing` into `~/.local/bin`, and runs the herdr server as a LaunchAgent (`~/Library/LaunchAgents/com.jlumley.herdr-server.plist`, see [herdr and the local network](#herdr-and-the-local-network-on-macos)); reloads the config in a running herdr server (`herdr/reload`) |
| `omp` | `~/.omp/agent/config.yml` (omp's settings), `~/.omp/agent/extensions/herdr-omp-task.ts`: tells herdr each omp session's name and whether its last reply waits on you; `~/.omp/agent/themes/everforest-kitty.json`: kitty's Everforest palette as omp's dark theme |
| `nvim` | `~/.config/nvim` → `nvim/nvim`; installs the latest stable Neovim when it is missing (`bash nvim/install --update` reinstalls it) |
| `hammerspoon` | `~/.hammerspoon/init.lua` (macOS only): alt+u/i/o/p focus kitty, the browser (Chrome on the Shopify Mac, Firefox on the personal Mac), Slack and Spotify |
| `keyboard` | nothing: QMK firmware for my Keychron K3 Max (`bash keyboard/build`, home row mods) and my Corne (`bash keyboard/build-corne`, Miryoku), the factory K3 keymap, and a copy of my wireless Eyelash Corne's ZMK config; see [keyboard/README.md](keyboard/README.md). The builds need nix |
| `bin` | scripts linked into `~/.local/bin`: `t` (to-do CLI), `dots`, `herdr-todos`, `herdr-attach` (run it for herdr: starts the herdr LaunchAgent on macOS, then attaches) |
| `brain-backup` | only on the work Mac, which has the brain bank and my Shopify Google Drive: a LaunchAgent (`~/Library/LaunchAgents/com.jlumley.brain-backup.plist`) that backs the bank up to that Drive every night (see [brain backup](#brain-backup)) |
| `brain-routine` | only where the brain bank has `skills/bank-routine/SKILL.md` (the work Mac): a LaunchAgent (`~/Library/LaunchAgents/com.jlumley.brain-routine.plist`) that every hour has omp write up each weekday that is over and not written up yet, the week on Fridays, and the month and quarter on their last weekday (see [brain routine](#brain-routine)) |

### Not installed by `./install`

- [Homebrew](https://brew.sh) on macOS (`.zprofile` loads it; `nvim/install` uses it to install Neovim).
- [Starship](https://starship.rs), fzf, and the `zsh-autosuggestions` and
  `zsh-syntax-highlighting` plugins (plus `zsh-completions` on macOS) from Homebrew or
  apt. `.zshrc` uses no framework: it sources whichever copy exists.
- [kitty](https://sw.kovidgoyal.net/kitty/), [herdr](https://herdr.dev), and the
  JetBrainsMono Nerd Font that `kitty.conf` asks for.
- [Hammerspoon](https://www.hammerspoon.org) on macOS: `brew install --cask hammerspoon`.
- omp, which runs through Shopify's `devx`; the `tec` lines in `.zshrc`, `.zprofile` and
  `.bashrc` come from Shopify's tec agent.
- Python 3.9 or newer for `t` and `herdr-todos` (macOS: `/usr/bin/python3`
  from the Xcode Command Line Tools; Debian: `apt install python3`). `herdr-now-playing`
  needs `swiftc`, also from the Command Line Tools.
- Google Drive for desktop, signed in to the Shopify account, for `brain-backup`.

## How the pieces fit

- **herdr is close to stock.** `herdr/config.toml` (linked by `herdr/install`) only sets the
  prefix to `ctrl+space`, asks for a name for each new workspace, and sets the Everforest
  colours. The old custom config is parked in `herdr/config.parked.toml`; everything below
  about `prefix+t` and the hidden sidebar describes it. To bring it back, copy it over
  `config.toml`.
- **kitty → herdr.** kitty windows open a plain login shell; run `herdr-attach` to get herdr.
  kitty keeps only terminal-level shortcuts and has none for herdr. Tabs, splits, scrollback
  and notifications live in herdr.
- **`ctrl+h/j/k/l` in Neovim crosses herdr panes.** Neovim (`nvim/nvim/lua/keymaps.lua`)
  moves between its splits and, at the edge, asks herdr to focus the next pane. Only inside
  herdr (`HERDR_ENV=1`).
- **herdr's sidebar is hidden** (`sidebar_collapsed_mode = "hidden"`; collapse it once with
  `prefix+b`, which herdr remembers). `omp/herdr-omp-task.ts` still reports each omp
  session's name as `$task` and `$needs` ("needs you") while its last reply ends with a
  "Waiting on you" list. `herdr-todos` and `herdr-now-playing` are still installed, but
  nothing runs them.
- **`prefix+t`** opens `t` in a popup. `t` keeps its files in `$T_DIR`, else
  `~/.brain/memory-bank/personal/tasks` when that folder exists (the work laptop), else
  `~/.local/share/t`, and creates them on first use. The to-do data itself stays on each
  machine; it is not in this repo.

## brain backup

My brain bank (`~/.brain/memory-bank/personal`) is a git repo with no remote, so
`brain submit` only commits it locally. `brain-backup/backup` copies it to
`My Drive/brain-backup/` on my Shopify Google Drive, and Google Drive for desktop uploads it:

- **`personal.bundle`:** a git bundle of every branch with its full history. Each run
  writes a new one next to it and renames it over the old one once `git bundle verify`
  passes, so a failed run keeps the last good bundle.
- **`personal/`:** the bank's files, git-ignored `local/` folders included, to read in the
  Drive app or at drive.google.com. No `.git` folder (Drive syncing one can corrupt it)
  and no symlinks; the bundle has both.
- **`RESTORE.txt`:** how to get the bank back (`brain-backup/RESTORE.txt`).

launchd runs it at 03:00, or when the Mac next wakes if it was asleep
(`brain-backup/com.jlumley.brain-backup.plist`). `brain-backup/install` sets it up only
where both the bank and the Shopify Google Drive exist. Each run adds a line to
`~/Library/Logs/brain-backup.log`; a failed run (Drive not mounted, the bundle or the copy
failing) also shows a macOS notification. To back up now:
`launchctl kickstart gui/$(id -u)/com.jlumley.brain-backup`.

The personal Mac has a separate bank at the same path: plain git, without the `brain` CLI,
backed up by its private GitHub remote, `jlumley/brain-bank`, when it is pushed.
brain-backup and brain-routine do not run there.

## brain routine

Every hour the brain bank's notes are brought up to date, with nobody at the terminal.
`brain-routine/routine` takes three steps: the bank's `skills/bank-routine/fetch` gathers
the day's evidence into one file (git, `gh`, `quick curl`, and meetings, mail and Slack
through the Tool Gateway); `omp -p`, on the general model role (Sonnet, from
`~/.omp/agent/config.local.yml`) with medium thinking, read, write and edit as its only
built-in tools and no MCP servers, writes the notes from that file following the bank's
`skills/bank-routine/SKILL.md`; then the routine commits them, signed, together with the
evidence file, saved in the bank as `history/daily/<YYYY-MM>/<date>-evidence.md` (private
Slack and mail text included, so it reaches the bank's Google Drive backup). The guide says
what goes in the daily note (`history/daily/<YYYY-MM>/<date>-dailyNote.md`), the weekly,
monthly and quarterly notes and `core/impactLog.md`, and has the notes link the bank's
projects and days as `[[wikilinks]]` for the bank's Obsidian graph. Each run also adds what
the day's evidence shows about a repo, cluster, service or tool to its note in the bank's
`systems/` folder, and the routine commits those notes too.

- **When.** launchd runs it every hour, on the hour, or when the Mac next wakes if it was
  asleep (`brain-routine/com.jlumley.brain-routine.plist`). That wake is often a dark wake:
  a sleeping Mac wakes for a few seconds every 15 minutes, too briefly for omp, so omp
  starts only when the Mac is fully awake, and a run in a dark wake leaves the note to a
  later one.
- **Which notes.** A weekday gets a daily note; a Friday also gets the weekly note, a
  month's last weekday the monthly note, and the last weekday of March, June, September and
  December the quarterly note too. A day is done when its notes were committed after the
  day was over; until then a note is a draft, because more of the day may need writing
  down. So no run writes up today: the first run after midnight does. Each run takes the
  oldest weekday among the 6 days before today that is not done and asks omp only for its
  notes that are not done: it writes what is missing, finishes what an earlier run left
  uncommitted (stopped, out of time, or unable to sign) and adds the rest of the day to a
  draft (a note written on request during its day). On a Friday it also writes the week's
  weekly note as a draft, and the first run after Friday finishes it. Done days are
  skipped, so running it again changes nothing, and a run with nothing to do ends at once.
  A day one run missed comes from a later one (Friday's after a weekend with the Mac
  shut); one older than 6 days is left alone.
- **Lid closed.** While fetch and omp run, `caffeinate -s` keeps the Mac running on power
  with the lid closed (display off). On battery macOS sleeps anyway; if that run doesn't
  finish, a later one finishes the day.
- **Stuck runs.** fetch is stopped after 5 minutes; omp stops after 20 minutes, and is
  killed 5 later. Signing goes through 1Password, which waits while it is locked: each
  commit attempt gets 2 minutes and one retry, then the notes stay uncommitted for the next
  run, never unsigned.
- **Failures.** A run that writes adds a few lines, with how long it took, and omp's last
  answer to `~/Library/Logs/brain-routine.log`, and one in a dark wake adds a line. A run
  where fetch or omp fails, a note is missing, uncommitted or (for a day that is over) still
  a draft, or a commit is unsigned also shows a macOS notification; something that stays
  broken shows one every hour the Mac is awake.
- To run it now: `launchctl kickstart gui/$(id -u)/com.jlumley.brain-routine`. For
  another day's note: `BRAIN_ROUTINE_DATE=2026-12-08 bash brain-routine/routine`.

## dots

`dots` runs git for this repo from any directory.

```sh
dots                      # branch, unpushed commits and uncommitted files
dots commit "message"     # commit everything that changed, then push
dots push                 # push unpushed commits
dots pull                 # fast-forward from GitHub (e.g. on another machine), then reload herdr's config
```

## herdr and the local network on macOS

macOS's Local Network privacy charges a process's local-network connections to the app
that started it, and drops them (`No route to host`) unless that app is allowed.

**The problem:** a herdr server started from a kitty window belongs to that window, and
the server outlives it. Once the window has closed, every program in every pane is cut
off from the LAN. The exceptions are Apple's own tools (`ssh`, `curl`), which is why it is
easy to miss. Allowing kitty or herdr in System Settings does not help, because the
window it is charged to no longer exists. The kernel log shows `tcp drop outgoing …
reason: NECP`.

**The fix:** on macOS the server runs as a LaunchAgent
(`herdr/com.jlumley.herdr-server.plist`), so macOS charges it to herdr itself:
- Allow "herdr" once when macOS asks. It may ask again after a herdr upgrade, because the
  upgrade is a new binary.
- `herdr-attach` starts the agent if it isn't running, so attaching never starts a server of
  its own. Run it rather than plain `herdr`.

**Switching an existing setup over:** run `bash herdr/install` (or `./install`), then
`herdr server stop`, and run `herdr-attach`. Stopping the server ends the processes in
its panes; herdr restores the layout.

**To check, from a herdr pane:**

```sh
python3 -c "import socket; socket.create_connection(('<a LAN address>', 22), 3); print('LAN ok')"
```

## Notes

- **Broken links.** If a tool rewrites one of these files by replacing it rather than
  editing it, the symlink is lost and changes stop showing up here. The tec agent edits
  `.zshrc`, `.zprofile` and `.bashrc`; `readlink ~/.zshrc` should print a path in this repo.
  Re-running that folder's `install` moves the replaced file aside and restores the link.
- **omp settings are public.** `/settings` and `omp config set` write straight into
  `omp/config.yml`, and this repo is public. Logins stay out of it (omp keeps them in
  `~/.omp/agent/agent.db`), but a token typed into a setting (`searxng.token`,
  `live.apiKey` and the like) would land here: give those an environment variable instead,
  and check `dots` before committing.
- **omp models are per machine.** The work laptop's model roles need Shopify's AI Proxy;
  the other machines only have Claude. So `omp/config.yml` leaves every model role `null`
  ("omp's default for this machine's logins"), and a machine that wants specific models
  puts them in an untracked `~/.omp/agent/config.local.yml`, which `.zshenv` loads on top
  through `PI_CONFIG_FILES`. omp's model selector saves to the shared file, so on the work
  laptop change roles in `config.local.yml`; `hooks/pre-commit` (enabled by
  `git/install`) refuses a commit that puts a model name into `omp/config.yml`. The shared
  file also sets every key Shopify's `devx omp` wrapper seeds on launch, so devx never
  writes Shopify defaults into it.
- **Not tracked.** `~/.gitconfig` stays machine-local: Shopify's dev tool manages it (commit
  signing, credentials) and sets the work email for every repo. Git reads it after
  `~/.config/git/config`, so it wins where both set the same key; `git/install` gives this
  repo the personal email locally.
- **Window management and app hotkeys: parked.** alt+u/i/o/p is the feature that matters
  most, and whatever provides it has to stay lightweight and simple. `hammerspoon/` does it
  today, but it isn't available on the work Mac right now, and moving tiling off AeroSpace is
  on hold too. The options and the decision record are in my private notes, to revisit later.
- **Neovim history.** `nvim/nvim` was merged from
  [jlumley/nvim](https://github.com/jlumley/nvim) (now archived) with `git subtree`, keeping
  its history. `git log -- nvim/nvim/<file>` stops at the merge commit; for earlier history
  use the old path, e.g. `git log 995dc0d^2 -- lua/keymaps.lua`.
- **Adding a tool.** Create a folder with the config and an `install` script following the
  others (move an existing file aside, then `ln -sf "$PWD/<folder>/<file>" <target>`).
  `./install` runs every folder that has one.
