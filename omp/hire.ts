// /hire makes this session a middle manager: a long-lived agent that owns one swimlane (e.g.
// code-review) in an org and can act in any repo, in its own herdr tab. An org is one piece of
// work across repos, kept as a brain bank project folder; its watercooler is the org's audit log
// and how its managers talk, and every org's managers share botco's all-hands. botco's rules
// (omp/lead-rules.md, which omp/install links into botco's folder) and all-hands are only in the
// work Mac's bank; elsewhere the brief leaves them out. Notes files keep the lead-notes-*.md name
// that the bank routine reads.
// @ts-nocheck

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const bank = join(homedir(), ".brain/memory-bank/personal");
const projects = join(bank, "projects/generic");
const rules = join(projects, "botco/local/lead-rules.md");
const allHands = join(projects, "botco/local/all-hands.md");
const newOrg = "New org";
const newSwimlane = "New swimlane";

export default function (pi) {
  pi.registerCommand("hire", {
    description: "Hire this session as an org's middle manager for one swimlane",
    handler: async (_args, ctx) => {
      const top = git(ctx.cwd, "rev-parse", "--show-toplevel") ?? ctx.cwd;
      // owner/name from origin, as org READMEs write it (e.g. Shopify/clickhouse-platform), so a
      // worktree matches its repo, not its folder; the folder name when there is no origin.
      const slug = git(top, "remote", "get-url", "origin")?.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? basename(top);

      const org = await pickOrg(ctx, slug);
      if (!org) return;
      const dir = join(projects, org);
      // Typing the name of a folder that exists joins it, active or not.
      const created = !existsSync(dir);
      if (created && !createOrg(ctx, org, dir)) return;

      const local = join(dir, "local");
      mkdirSync(local, { recursive: true });
      const swimlane = await pickSwimlane(ctx, org, local);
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
      };
      const notesExisted = existsSync(hire.notes);
      if (!notesExisted) writeFileSync(hire.notes, notesTemplate(hire));
      if (!existsSync(hire.watercooler)) writeFileSync(hire.watercooler, watercoolerTemplate(org));

      await pi.setSessionName(`${org} · ${swimlane}`);
      await pi.sendUserMessage(brief(hire, notesExisted));
    },
  });
}

function git(cwd: string, ...args: string[]): string | undefined {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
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
  if (!name) return;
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
