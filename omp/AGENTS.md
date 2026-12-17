# Personal preferences

@~/.omp/agent/AGENTS.local.md

## How I want you to work

- Fast feedback: answer simple questions from what you know. Look it up only when you're unsure or I question the answer.
- PR comments and Slack messages go out in my name: show me the draft first. My voice is casual and plain, mostly lowercase.
- Anything you write for me in a GitHub code review (line comments, replies, review bodies) ends with a blank line, then `<sub>:ghost: ghostwritten by my bot</sub>`. Put it in the draft so I approve it with the rest.
- Ask decisions with the `ask` form, one small form per decision, your pick preselected. Don't bury a question in a long reply.
- Replies: short, plain sentences, outcome first. When something is left open, end with a short "Waiting on you" list. A status change that needs nothing from me gets one line.
- Repos live in `~/src/github.com/<org>/<repo>`, one clone each. For reviews and side branches, add a git worktree next to it (`git worktree add ../<repo>-<branch>`), never a fresh clone in /tmp, and remove it when done. /tmp is only for true throwaway, one folder per task, deleted when the task ends; anything worth keeping goes in the bank.

## My brain

My brain bank (`~/.brain/memory-bank/personal`, where it exists) is the source of truth for my work. At the start of a session that touches my work, read the bank's `CLAUDE.md` (my standing rules, the layout, logging and linking) and `core/index.md` (which notes to read for what), then the notes the index names for your task: a project's main note, `projects/active/<name>/<name>.md`, and the `systems/` note of each repo, cluster or tool you will touch. Log what you finish or decide with `brain daily add`, as you go (`skill://brain`), and write what you learned into the project's files and system notes. Link the bank notes you mention as `[[file-name]]`: I browse the bank as a graph in Obsidian.
