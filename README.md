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
| `kitty` | `~/.config/kitty/kitty.conf`, `everforest.conf`: kitty only starts herdr, through `herdr-attach` |
| `herdr` | `~/.config/herdr/config.toml`; on macOS also builds `herdr/now-playing` and links `herdr-now-playing` into `~/.local/bin`, and runs the herdr server as a LaunchAgent (`~/Library/LaunchAgents/com.jlumley.herdr-server.plist`, see [herdr and the local network](#herdr-and-the-local-network-on-macos)); reloads the config in a running herdr server (`herdr/reload`) |
| `omp` | `~/.omp/agent/config.yml` (omp's settings), `~/.omp/agent/extensions/herdr-omp-task.ts`: omp session names in herdr's sidebar; `~/.omp/agent/themes/everforest-kitty.json`: kitty's Everforest palette as omp's dark theme |
| `shepherd` | shepherd, a chief of staff for the agents in herdr (see [shepherd](#shepherd)): `shepherd` in `~/.local/bin`; its folder `~/.local/share/shepherd`, with `AGENTS.md` linked and `MEMORY.md` copied once; `~/.omp/agent/extensions/shepherd.ts`; and `shepherd/` linked as a herdr plugin |
| `nvim` | `~/.config/nvim` → `nvim/nvim`; installs the latest stable Neovim when it is missing (`bash nvim/install --update` reinstalls it) |
| `hammerspoon` | `~/.hammerspoon/init.lua` (macOS only): alt+u/i/o/p focus kitty, the browser (Chrome on the Shopify Mac, Firefox on the personal Mac), Slack and Spotify |
| `alfred` | the "Open Quick Site" workflow (macOS only; needs Alfred 6 with the Powerpack): `alfred/open-quick-site` linked into Alfred's `workflows/` folder, so typing `quick jlumley-learning` in Alfred opens `https://jlumley-learning.quick.shopify.io` in the default browser |
| `bin` | scripts linked into `~/.local/bin`: `t` (to-do CLI), `dots`, `herdr-todos`, `herdr-attach` (what kitty runs: starts the herdr LaunchAgent on macOS, then attaches) |
| `brain-backup` | only on the Mac that has the brain bank: a LaunchAgent (`~/Library/LaunchAgents/com.jlumley.brain-backup.plist`) that backs the bank up to my Shopify Google Drive every night (see [brain backup](#brain-backup)) |
| `brain-routine` | only on the Mac that has the brain bank: a LaunchAgent (`~/Library/LaunchAgents/com.jlumley.brain-routine.plist`) that has omp write the bank's daily note every morning, and the weekly note on Fridays (see [brain routine](#brain-routine)) |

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
- Python 3.9 or newer for `t`, `herdr-todos` and `shepherd` (macOS: `/usr/bin/python3`
  from the Xcode Command Line Tools; Debian: `apt install python3`). `herdr-now-playing`
  needs `swiftc`, also from the Command Line Tools.
- Google Drive for desktop, signed in to the Shopify account, for `brain-backup`.

## How the pieces fit

- **kitty → herdr.** Every kitty window runs herdr (`shell` in `kitty.conf`); kitty keeps
  only terminal-level shortcuts. Tabs, splits, scrollback and notifications live in herdr.
- **kitty shortcuts type herdr's prefix.** `cmd+1..9` (tab N), `ctrl+1..9` (workspace N),
  `cmd+t` (new tab) and `cmd+w` (close tab) send `ctrl+b` followed by a key. If you change
  `keys.prefix` in `herdr/config.toml`, update those `send_text` lines in `kitty.conf` too.
- **`ctrl+h/j/k/l` crosses herdr panes.** Neovim (`nvim/nvim/lua/keymaps.lua`) moves between
  its splits and, at the edge, asks herdr to focus the next pane; zsh (`.zshrc`) does the
  same at the prompt. Both only inside herdr (`HERDR_ENV=1`).
- **herdr's agent sidebar.** omp rows show `$task`, reported by
  `omp/herdr-omp-task.ts`: the omp session name without its emoji. Other agents show their
  terminal title.
- **herdr's TODO panel.** herdr can't hide its Spaces panel, so it shows open to-dos
  instead of workspaces: a TODO title over three lists, IMPORTANT (high priority or due
  within a week), QUICK (`t a … q` or `t q <id>` marks a few-minute task) and LATER for
  the rest, on 9 lines, long items wrapped, due dates in `t`'s colours. herdr runs
  `bin/herdr-todos` every 10s from a tab bar command entry; it reads `t json` and reports
  each line as tokens on workspace 1, which
  `[ui.sidebar.spaces]` renders. `prefix+t` opens `t` in a popup and refreshes on close.
  `t` keeps its files in `$T_DIR`, else `~/.brain/memory-bank/personal/tasks` when the
  brain bank exists (this laptop), else `~/.local/share/t`, and creates them on first use,
  so the panel and `prefix+t` work on any machine after `./install`. The to-do data itself
  stays on each machine; it is not in this repo.
- **Now playing in herdr's sidebar.** Above the to-dos, 4 rows show what the Spotify
  desktop app is playing: NOW PLAYING or PAUSED, the title, artist · album, and elapsed
  time, a progress bar (green for played, dark grey for the rest) and the duration, then
  two blank rows before the to-dos. herdr runs `herdr-now-playing` (Swift, in
  `herdr/now-playing`) every second from a tab bar command entry; it reads Spotify with
  Apple events and reports the rows as tokens on workspace 1 that expire after 5s, so they
  disappear when Spotify stops. It caches the current track's details in
  `~/.local/state/herdr-now-playing`.

## shepherd

shepherd is a chief of staff for the agents in herdr: one omp agent that runs the others.
Ask it for something and it hands the work to the right agent, keeps track of it, and
tells you how it went, or asks you when it needs a decision.

- **Talking to it.** `prefix+a` opens shepherd in a popup over whatever you're doing, and
  `ctrl+b q` puts it away; `shepherd` in a shell switches to its workspace instead. Either
  starts it if it isn't running.
- **The board.** In shepherd's workspace, a narrow pane on the right of its chat (about a
  third of it, 44 to 64 columns) runs `shepherd board --watch`: one screen on what needs
  you (blocked, up for review, gone, stalled, working on without a report, over budget),
  what is working, who is idle and what closed today, and for a task in a git checkout its
  branch, commits beyond main, uncommitted files and whether it is pushed. It reads the
  ledger, one herdr snapshot and local git refs and calls no model, takes no lock and
  writes nothing, so it costs nothing to leave open. `shepherd` and `prefix+a` put the
  pane there when it is missing, once and without taking focus from the chat; `shepherd
  board --dock` adds it to a session that is already running, and `--undock` (or `q` in
  the pane) puts it away without touching shepherd. It is a pane because herdr's sidebar
  rows are full (Spotify and the to-dos use its 16). `shepherd board` prints it once in
  any terminal, and `--json` gives scripts the same data.
- **What it does.** It knows who is doing what (`shepherd agents`), hands work to an
  agent already on that project or starts one in a new tab, in its own git worktree if
  another agent is in the checkout (`shepherd send`, `shepherd spawn`). Each hand-off is
  a task on its ledger (`shepherd tasks`): the prompt goes out with the task's id, what
  done means and a time budget, and the agent reports back with `shepherd report`.
  shepherd comes back when the agent reports, finishes its turn, gets blocked on an
  approval or a question, or goes away, checks the outcome, and closes the task. It also
  takes reminders (`shepherd remind 30m …`) and watches commands, like a CI status,
  until their output changes or they succeed (`shepherd check`).
- **What it asks first.** Deploying, pushing or merging; deleting things; anything near
  production or secrets; answering an agent's question you haven't told it how to answer;
  starting agents for work you didn't ask for. It never stops or closes an agent by itself.
- **Its folder,** `~/.local/share/shepherd`, holds its role, `AGENTS.md` (linked from
  `shepherd/AGENTS.md`: edit it to change how shepherd works), and `MEMORY.md`, the
  standing instructions and facts it keeps as you tell it things. The memory stays on
  each machine.
- **How it hears news.** herdr runs `shepherd hook` when an agent's state changes (the
  `shepherd/herdr-plugin.toml` plugin), and `shepherd tick` every 30s from a tab bar
  command entry, for reminders, checks and a watch over open tasks: a prompt that didn't
  land, an agent that stalls, works on without reporting or runs over its budget, and
  whatever a missed event left wrong. Both leave notes in
  `~/.local/state/shepherd/inbox`, and `shepherd.ts`, an omp extension that only acts in
  shepherd's own session, hands them to shepherd as a message queued behind its current
  turn, so a note never interrupts it or lands in what you're typing. shepherd's model
  only runs when there is news, so it costs nothing while nothing happens. Its open
  tasks, reminders and checks are in `~/.local/state/shepherd/state.json`, closed tasks
  in `history.jsonl` beside it; `python3 -m unittest discover -s shepherd` tests it.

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
where the bank exists. Each run adds a line to `~/Library/Logs/brain-backup.log`; a failed
run (Drive not mounted, the bundle or the copy failing) also shows a macOS notification. To
back up now: `launchctl kickstart gui/$(id -u)/com.jlumley.brain-backup`.

## brain routine

Every morning omp writes up the day before in the brain bank, with nobody at the terminal:
`brain-routine/routine` runs `omp -p` in the bank on the general model role (Sonnet, from
`~/.omp/agent/config.local.yml`), pointed at the bank's own procedure,
`skills/bank-routine/SKILL.md`. The procedure says what goes in the daily note
(`history/daily/<YYYY-MM>/<date>-dailyNote.md`), the weekly note and `core/impactLog.md`,
and has omp make one signed local commit.

- **When.** launchd runs it at 08:00, or when the Mac next wakes if it was asleep
  (`brain-routine/com.jlumley.brain-routine.plist`). On Fridays it asks for the weekly
  note too. A note that is already there is never written again, and when every note is
  there omp doesn't start, so each note is written once.
- **Stuck runs.** omp stops after 45 minutes, and is killed 5 later. Signing goes through
  1Password, which waits while it is locked: omp is told to give each commit 2 minutes and
  one retry, then leave the note uncommitted, never unsigned.
- **Failures.** Each run adds a few lines and omp's last answer to
  `~/Library/Logs/brain-routine.log`. A run where omp fails, a note is missing or
  uncommitted, or a commit is unsigned also shows a macOS notification.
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
- kitty runs `herdr-attach`, which starts the agent if it isn't running, so a kitty window
  never starts a server of its own.

**Switching an existing setup over:** run `bash herdr/install` (or `./install`), then
`herdr server stop`, and open a kitty window. Stopping the server ends the processes in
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
