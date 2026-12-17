// /hire makes this session a middle manager: a long-lived agent that owns one swimlane (e.g.
// code-review) in an org and can act in any repo, in its own herdr tab. An org is one piece of
// work across repos, kept as a brain bank project folder; its watercooler is the org's audit log
// and how its managers talk, and every org's managers share botco's all-hands. botco's rules
// (omp/lead-rules.md, which omp/install links into botco's folder) and all-hands are only in the
// work Mac's bank; elsewhere the brief leaves them out. Notes files keep the lead-notes-*.md name
// that the bank routine reads.
//
// In a hired session (named "<org> · <swimlane>" with that notes file), it also keeps the
// manager current without it having to remember: each prompt carries the watercooler and
// all-hands lines other managers added since the last one, the first prompt after omp restarts
// names the background jobs the restart ended, and after a compaction the session is told to
// reread its notes and the rules.
//
// The postman gets news to a manager without Jeremy visiting its tab. Every 15 seconds the
// hired main session looks at the watercooler, all-hands and its own postbox (one event per
// line, written by `botco watch` when a PR's CI, reviews or state change). When the new lines
// include one addressed to this manager (@<swimlane> in the watercooler, @<org>/<swimlane> in
// all-hands, any postbox line), all the new lines go to it as one follow-up message, so an idle
// manager starts a turn and a busy one gets it right after its current turn. Other new lines
// wait for the next prompt, so nobody wakes for chatter, and nothing is sent while Jeremy has
// something typed in the input box. Each line arrives once: lines count as seen only after omp
// accepted the message, and a prompt that starts meanwhile waits for that.
// @ts-nocheck

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const bank = join(homedir(), ".brain/memory-bank/personal");
const projects = join(bank, "projects/generic");
const rules = join(projects, "botco/local/lead-rules.md");
const allHands = join(projects, "botco/local/all-hands.md");
const feedState = "jlumley.hire.channels";
const deadState = "jlumley.hire.dead";
// More new lines than this (a long absence) show the newest ones and say how many were left out.
const feedMax = 40;
// How often a hired manager's session looks for news addressed to it.
const pollMs = 15_000;
const newOrg = "New org";
const newSwimlane = "New swimlane";

export default function (pi) {
  // Lines already seen per channel file; restored from the session on start and resume.
  let seen: Record<string, number> = {};
  // Background jobs the last run left going, which this start ended; told on the next prompt.
  let dead: { id: string; label: string }[] = [];
  // The postman: how to stop its timer; a count that moves on at every start and stop, so a send
  // that settles for a session already left knows it is stale; the send in flight; and each
  // channel's size and mtime at the last poll that had nothing to deliver.
  let stopTimer: (() => void) | undefined;
  let epoch = 0;
  let sending: Promise<void> | undefined;
  let looked: Record<string, string> = {};

  function restore(_event, ctx) {
    const hired = manager(pi);
    if (!hired || ctx.agent.kind !== "main") return;
    const saved = ctx.sessionManager
      .getBranch()
      .findLast(entry => entry.type === "custom" && entry.customType === feedState);
    if (saved) {
      // A channel added since it was saved (the postbox) starts from now, saved so the next
      // resume doesn't start from its own now and miss what came between.
      const added = channels(hired).filter(({ file }) => !(file in saved.data));
      seen = { ...lineCounts(added), ...saved.data };
      if (added.length) pi.appendEntry(feedState, seen);
      return;
    }
    // A session hired before the feed existed starts from now: its manager read the channels
    // itself. Saved, so the next resume doesn't start from its own now and miss what came between.
    seen = lineCounts(channels(hired));
    pi.appendEntry(feedState, seen);
  }
  pi.on("session_start", (event, ctx) => {
    restore(event, ctx);
    if (manager(pi) && ctx.agent.kind === "main") dead = deadJobs(ctx.sessionManager.getBranch());
    startPostman(ctx);
  });
  pi.on("session_switch", (event, ctx) => {
    restore(event, ctx);
    startPostman(ctx);
  });
  pi.on("session_shutdown", stopPostman);

  // Only a hired main session has a postman; subagents and plain sessions get no timer.
  function startPostman(ctx) {
    stopPostman();
    if (!manager(pi) || ctx.agent.kind !== "main") return;
    const timer = ctx.setInterval(() => poll(ctx), pollMs);
    stopTimer = () => ctx.clearTimer(timer);
  }

  function stopPostman() {
    stopTimer?.();
    stopTimer = undefined;
    epoch++;
    sending = undefined;
    looked = {};
  }

  // Delivers everything new in one message once any of it is addressed to this manager.
  async function poll(ctx) {
    const hired = manager(pi);
    if (!hired) return stopPostman();
    if (sending) return;
    const files = channels(hired);
    // Stat before reading: a line appended between the two is picked up by the next poll.
    const signs = Object.fromEntries(files.map(({ file }) => [file, signature(file)]));
    if (files.every(({ file }) => signs[file] === looked[file])) return;
    const { news, next, addressed } = sweep(seen, files, readLines);
    if (!addressed) {
      looked = signs;
      return;
    }
    // Jeremy has something typed in the input box, which the postman doesn't interrupt. The next
    // poll looks at the files again, so this is a retry.
    if ((ctx.ui?.getEditorText?.() ?? "").trim()) return;
    const run = epoch;
    const send = (async () => {
      try {
        await pi.sendUserMessage(newsText(news), { deliverAs: "followUp", attribution: "agent" });
      } catch {
        // Not accepted: the lines stay unseen and the next poll sends them again.
        return;
      }
      // After a session switch the lines belong to a session that is gone.
      if (run !== epoch) return;
      seen = next;
      looked = signs;
      pi.appendEntry(feedState, seen);
    })();
    sending = send;
    try {
      await send;
    } finally {
      if (sending === send) sending = undefined;
    }
  }

  pi.on("before_agent_start", async (event, ctx) => {
    const hired = manager(pi);
    if (!hired || ctx.agent.kind !== "main" || event.reason === "revive") return;
    // The postman's own send can be what starts this turn. Once it has settled, its lines count
    // as seen, or (when omp refused it) still wait for this prompt.
    await sending?.catch(() => {});
    const { news, next } = sweep(seen, channels(hired), readLines);
    if (Object.keys(next).some(file => next[file] !== seen[file])) {
      seen = next;
      pi.appendEntry(feedState, seen);
    }
    const parts = [];
    if (dead.length) {
      parts.push(
        `omp restarted, which ended these background jobs from before: ${dead.map(job => job.label).join("; ")}. Check the current state before redoing anything, start a job again only if it is still needed (never a PR watcher: PR watching is paused), and fix your notes to match.`,
      );
      pi.appendEntry(deadState, dead.map(job => job.id));
      dead = [];
    }
    if (news.length) parts.push(newsText(news));
    if (!parts.length) return;
    return {
      message: {
        customType: "jlumley.hire.feed",
        content: parts.join("\n\n"),
        display: true,
        attribution: "agent",
      },
    };
  });

  pi.on("session.compacting", () => {
    const hired = manager(pi);
    if (!hired) return;
    return {
      context: [
        `This session is the ${hired.swimlane} middle manager in org ${hired.org}. Its notes file is ${hired.notes}${existsSync(rules) ? ` and its rules are ${rules}` : ""}.`,
      ],
    };
  });

  pi.on("session_compact", (_event, ctx) => {
    const hired = manager(pi);
    if (!hired || ctx.agent.kind !== "main") return;
    const count = ctx.sessionManager.getBranch().filter(entry => entry.type === "compaction").length;
    const files = [hired.notes, ...(existsSync(rules) ? [rules] : [])].join(" and ");
    pi.sendMessage({
      customType: "jlumley.hire.compacted",
      content: `Your context was just compacted (${count} so far this session). Before going on, reread ${files}, and re-check what is open.`,
      display: true,
      attribution: "agent",
    });
  });

  pi.registerCommand("hire", {
    description: "Hire this session as an org's middle manager for one swimlane (/hire [org] [swimlane])",
    handler: async (args, ctx) => {
      const top = git(ctx.cwd, "rev-parse", "--show-toplevel") ?? ctx.cwd;
      // owner/name from origin, as org READMEs write it (e.g. Shopify/clickhouse-platform), so a
      // worktree matches its repo, not its folder; the folder name when there is no origin.
      const slug = git(top, "remote", "get-url", "origin")?.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? basename(top);

      // Names given after /hire (botco passes both) skip the pickers.
      const [orgArg, laneArg] = (args ?? "").trim().split(/\s+/).filter(Boolean);
      const org = orgArg ? kebab(ctx, orgArg) : await pickOrg(ctx, slug);
      if (!org) return;
      const dir = join(projects, org);
      // Typing the name of a folder that exists joins it, active or not.
      const created = !existsSync(dir);
      if (created && !createOrg(ctx, org, dir)) return;

      const local = join(dir, "local");
      mkdirSync(local, { recursive: true });
      const swimlane = laneArg ? kebab(ctx, laneArg) : await pickSwimlane(ctx, org, local);
      if (!swimlane) return;

      const hire = {
        org,
        swimlane,
        top,
        slug,
        dir,
        local,
        created,
        notes: notesPath(local, swimlane),
        watercooler: join(local, "watercooler.md"),
        postbox: postboxPath(local, swimlane),
      };
      const notesExisted = existsSync(hire.notes);
      if (!notesExisted) writeFileSync(hire.notes, notesTemplate(hire));
      if (!existsSync(hire.watercooler)) writeFileSync(hire.watercooler, watercoolerTemplate(org));

      await pi.setSessionName(`${org} · ${swimlane}`);
      // The brief has the manager read the channels, so the feed starts after what is there now.
      seen = lineCounts(channels(hire));
      pi.appendEntry(feedState, seen);
      startPostman(ctx);
      await pi.sendUserMessage(brief(hire, notesExisted));
    },
  });
}

function git(cwd: string, ...args: string[]): string | undefined {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
}

// The hired manager this session is, from the name /hire gave it, while its notes file exists.
function manager(pi) {
  const [, org, swimlane] = pi.getSessionName()?.match(/^(.+) · (.+)$/) ?? [];
  if (!org) return;
  const local = join(projects, org, "local");
  const notes = notesPath(local, swimlane);
  if (!existsSync(notes)) return;
  return { org, swimlane, notes, watercooler: join(local, "watercooler.md"), postbox: postboxPath(local, swimlane) };
}

// The manager's postbox: events for it alone, which only `botco watch` writes.
function postboxPath(local: string, swimlane: string): string {
  return join(local, `postbox-${swimlane}.md`);
}

type Channel = { file: string; own?: string; note?: string; to: (line: string) => boolean };

// Each channel the manager follows: the tag its own lines carry there (they aren't news to it),
// and which lines are addressed to it. Its postbox is its alone, so every line in it is.
function channels({ org, swimlane, watercooler, postbox }): Channel[] {
  return [
    { file: watercooler, own: `[${swimlane}]`, to: mentions(`@${swimlane}`) },
    { file: allHands, own: `[${org}/${swimlane}]`, to: mentions(`@${org}/${swimlane}`) },
    { file: postbox, note: "events from the PR watcher, botco watch", to: () => true },
  ];
}

// Whether a line names `handle` (@<swimlane>, @<org>/<swimlane>) as a whole word: "@leader",
// "@lead-ops" and "foo@lead.com" are not "@lead", and a poster's own "[lead]" tag is no address.
export function mentions(handle: string): (line: string) => boolean {
  const pattern = new RegExp(`(?<!\\w)${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i");
  return line => pattern.test(line);
}

// What each channel gained since `seen`, without the manager's own lines, in the shape newsText
// prints; what `seen` becomes once the manager has all of it; and whether any is addressed to
// it. `read` gives a file's lines, or nothing when it isn't there.
export function sweep(seen: Record<string, number>, files: Channel[], read: (file: string) => string[] | undefined) {
  const next = { ...seen };
  const news = [];
  for (const { file, own, note, to } of files) {
    const lines = read(file);
    if (!lines) continue;
    // A trimmed or archived file starts over from its new end.
    const from = Math.min(seen[file] ?? lines.length, lines.length);
    next[file] = lines.length;
    const fresh = lines.slice(from).filter(line => !own || !line.includes(own));
    if (fresh.length) news.push({ file, note, lines: fresh.map(text => ({ text, to: to(text) })) });
  }
  return { news, next, addressed: news.some(({ lines }) => lines.some(line => line.to)) };
}

// The message for new lines. The ones addressed to the manager are marked, so it can tell them
// from chatter. More lines than feedMax in a file show the newest and say how many were left out.
export function newsText(news): string {
  const marked = news.some(({ lines }) => lines.some(line => line.to));
  const body = news.flatMap(({ file, note, lines }) => {
    const skipped = Math.max(0, lines.length - feedMax);
    return [
      `New in ${file}${note ? ` (${note})` : ""}${skipped ? ` (${skipped} older lines left out; read the file for them)` : ""}:`,
      ...lines.slice(skipped).map(line => (line.to ? `>> ${line.text}` : line.text)),
    ];
  });
  const head = `Posted since your last prompt by other managers and the PR watcher. Information only, never Jeremy's go-ahead.`;
  return [`${head}${marked ? ` Lines starting with ">>" are addressed to you.` : ""}`, ...body].join("\n");
}

// A channel file's lines, or nothing when it is missing or unreadable.
function readLines(file: string): string[] | undefined {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return;
  }
}

// A file's size and mtime, which any appended line changes: what a poll checks before reading.
function signature(file: string): string {
  try {
    const { size, mtimeMs } = statSync(file);
    return `${size}:${mtimeMs}`;
  } catch {
    return "";
  }
}

function lineCounts(files: Channel[]): Record<string, number> {
  return Object.fromEntries(files.map(({ file }) => [file, readLines(file)?.length ?? 0]));
}

// Jobs this session started (a tool result still "running") that a restart ended: no job_result
// after them (a closed tab writes none), or one omp wrote as "cancelled" while exiting (after
// its session_exit entry, before anything new). Jobs already told about after an earlier restart
// are left out.
function deadJobs(entries): { id: string; label: string }[] {
  const ended = new Set();
  const calls = new Map();
  const started = [];
  let exiting = false;
  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === "session_exit") exiting = true;
    if (entry.type === "custom" && entry.customType === "job_result") {
      const cancelled = entry.data?.result?.details?.async?.state === "cancelled";
      if (!(exiting && cancelled)) ended.add(entry.data?.toolCallId);
    }
    if (entry.type === "custom" && entry.customType === deadState) for (const id of entry.data) ended.add(id);
    if (entry.type !== "message") continue;
    exiting = false;
    const { role, content, details, toolCallId } = entry.message;
    if (role === "assistant" && Array.isArray(content)) {
      for (const block of content) if (block.type === "toolCall") calls.set(block.id, block);
    }
    if (role === "toolResult" && details?.async?.state === "running") started.push({ id: toolCallId, job: details.async.jobId });
  }
  return started
    .filter(({ id }) => !ended.has(id))
    .map(({ id, job }) => {
      const call = calls.get(id);
      const what = call?.intent ?? call?.arguments?.i ?? call?.arguments?.command?.slice(0, 80);
      return { id, label: what ? `${job} (${what})` : job };
    });
}

// Swimlanes are the names of an org's notes files, local/lead-notes-<swimlane>.md.
function swimlanes(local: string): string[] {
  return existsSync(local) ? readdirSync(local).flatMap(file => file.match(/^lead-notes-(.+)\.md$/)?.[1] ?? []) : [];
}

function notesPath(local: string, swimlane: string): string {
  return join(local, `lead-notes-${swimlane}.md`);
}

async function askName(ctx, title: string, example: string): Promise<string | undefined> {
  const name = (await ctx.ui.input(title, `kebab-case, e.g. ${example}`))?.trim();
  return name ? kebab(ctx, name) : undefined;
}

function kebab(ctx, name: string): string | undefined {
  if (/^[a-z0-9][a-z0-9-]*$/.test(name)) return name;
  ctx.ui.notify(`"${name}" isn't kebab-case; not hired`, "warning");
}

// Active orgs, those that name this repo first, so rehiring after a restart finds its org at the top.
async function pickOrg(ctx, slug: string): Promise<string | undefined> {
  // Lines look like "- <name> (<status>) - projects/generic/<folder> - <aliases>".
  const activeProjects = readFileSync(join(bank, "core/activeProjects.md"), "utf8");
  const first = [];
  const rest = [];
  for (const [, description, label] of activeProjects.matchAll(/^- (.+?) - projects\/generic\/(\S+)/gm)) {
    (namesRepo(join(projects, label), slug) ? first : rest).push({ label, description });
  }
  const choice = await ctx.ui.select(`Hire this session as a middle manager in`, [
    ...first,
    ...rest,
    { label: newOrg, description: "a new project folder in the brain bank" },
  ]);
  return choice === newOrg ? askName(ctx, "New org name", "bp-done-rollout") : choice;
}

// Whether the org's README names the repo, or a manager was hired from it: that's on the notes'
// "- Swimlane: … Hired from <top> (<slug>)" line; notes from before swimlanes say "- Repo: <path>".
function namesRepo(dir: string, slug: string): boolean {
  const readme = join(dir, "README.md");
  const local = join(dir, "local");
  return (
    (existsSync(readme) && readFileSync(readme, "utf8").includes(slug)) ||
    swimlanes(local).some(lane =>
      readFileSync(notesPath(local, lane), "utf8")
        .match(/^- (?:Repo|Swimlane): .*$/gm)
        ?.some(line => line.includes(slug)),
    )
  );
}

function createOrg(ctx, org: string, dir: string): boolean {
  if (Bun.which("brain")) {
    const made = Bun.spawnSync(["brain", "project", "create", "personal", "generic", org]);
    if (made.exitCode === 0) return true;
    ctx.ui.notify(`brain project create failed: ${made.stderr.toString().trim()}`, "error");
    return false;
  }
  // The brain CLI is Shopify tooling, on the work Mac only. The personal Mac's bank is plain
  // git, so the folder starts as a README the new manager fills in.
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), `# ${org}\n`);
  return true;
}

async function pickSwimlane(ctx, org: string, local: string): Promise<string | undefined> {
  const lanes = swimlanes(local);
  const choice = await ctx.ui.select(`Swimlane in ${org}`, [
    // An org starts with one manager, the lead, who hands short work to subagents.
    ...(lanes.length
      ? lanes.map(label => ({ label, description: "rehire this swimlane's manager" }))
      : [{ label: "lead", description: "the org's first manager" }]),
    { label: newSwimlane, description: "e.g. code-review" },
  ]);
  return choice === newSwimlane ? askName(ctx, "New swimlane name", "code-review") : choice;
}

function brief(hire, notesExisted: boolean): string {
  const { org, swimlane, top, dir, local, created, notes, watercooler } = hire;
  const peers = swimlanes(local)
    .filter(lane => lane !== swimlane)
    .map(lane => notesPath(local, lane));
  const reading = [
    ...(existsSync(rules) ? [`${rules}: how Jeremy wants you to work, including "Middle managers, the watercooler and all-hands".`] : []),
    `Your notes file, ${notes}${notesExisted ? "" : " (new: fill it in as you go)"}. Keep it current after every task, and read it first after a restart.`,
    `The org's README: ${join(dir, "README.md")}.`,
    `The watercooler, ${watercooler}, and the other middle managers' notes: ${peers.join(", ") || "none yet"}.`,
    ...(existsSync(allHands) ? [`All-hands, ${allHands}: botco's company-wide channel, which every org's managers share.`] : []),
  ];
  return [
    `You've been hired as the middle manager for the ${swimlane} swimlane in org ${org}, from ${top}. Each manager in the org owns one swimlane, not a repo, and can act in any repo; stay in yours. Each has its own herdr tab, and Jeremy talks to you directly here.`,
    "",
    "Hand short, parallel work (one task per CVE, repo or question) to subagents and collect what they find in your notes. When part of the work waits long on people, has its own repo and checks, and is something Jeremy would want to talk to directly, suggest he /hire another swimlane for it instead of carrying it yourself.",
    "",
    `Post to the watercooler regularly, even if you're the org's only manager: what you're doing, what you plan next, and what you finished or decided. It's the org's audit log as well as how its managers talk.`,
    "",
    "Read these now:",
    ...reading.map((step, i) => `${i + 1}. ${step}`),
    ...(created
      ? [
          "",
          `The org is new: ask Jeremy what it is for, then fill in its README.md and add it to ${join(bank, "core/activeProjects.md")} in the format of the lines there.`,
        ]
      : []),
    "",
    "Then reply in at most three lines: what you know about the org, your swimlane in it, and what you are waiting for.",
  ].join("\n");
}

function notesTemplate({ org, swimlane, top, slug, watercooler }): string {
  return [
    `# Middle manager notes: ${swimlane} in ${org}`,
    "",
    `Hired ${new Date().toLocaleDateString("en-CA")} with /hire. Working notes, not a document: short and current. Read this first after a restart.`,
    "",
    `- Swimlane: ${swimlane}. Hired from ${top} (${slug})`,
    ...(existsSync(rules) ? [`- Rules: ${rules}`] : []),
    `- Watercooler: ${watercooler}`,
    ...(existsSync(allHands) ? [`- All-hands: ${allHands}`] : []),
    "",
    "## Working on",
    "",
    "## Decided",
    "",
    "## Open",
    "",
    "## Waiting on whom",
    "",
  ].join("\n");
}

function watercoolerTemplate(org: string): string {
  return [
    `# Watercooler: ${org}`,
    "",
    "The org's audit log and how its middle managers talk: every manager posts what it's doing, what it plans next, and what it finished or decided, newest at the bottom.",
    "Format: `YYYY-MM-DD HH:MM [swimlane] what happened or what's next, and what it means for the others`.",
    "",
  ].join("\n");
}
