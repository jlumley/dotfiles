// /hire makes this session a middle manager: a long-lived agent that owns one swimlane (e.g.
// code-review) in an org and can act in any repo, in its own herdr tab. An org is one piece of
// work across repos, kept as a brain bank project folder. It lists the active ones, first those
// whose README names this repo or that have notes named after it, plus "New org"; then the org's
// swimlanes plus "New swimlane"; names the session "<org> · <swimlane>" for herdr's sidebar; makes the manager's
// notes file and the org's watercooler (the shared log where its managers gossip); then sends the
// brief, which also points at botco's all-hands (the one channel every org's managers share). The
// rules and all-hands live in botco's local folder, which only the work Mac's bank has; elsewhere
// the brief leaves those steps out. Notes files keep the lead-notes-*.md name that the bank routine reads.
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

function git(cwd: string, ...args: string[]): string | undefined {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
}

export default function (pi) {
  pi.registerCommand("hire", {
    description: "Hire this session as an org's middle manager for one swimlane",
    handler: async (_args, ctx) => {
      const top = git(ctx.cwd, "rev-parse", "--show-toplevel") ?? ctx.cwd;
      // Org READMEs name repos as owner/name, e.g. Shopify/clickhouse-platform.
      const origin = git(top, "remote", "get-url", "origin")?.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)?.[1];
      // Named after origin when there is one, so a worktree's manager gets its repo's name, not the folder's.
      const repo = origin?.split("/")[1] ?? basename(top);
      const slug = origin ?? repo;

      // Lines look like "- <name> (<status>) - projects/generic/<folder> - <aliases>".
      const activeProjects = readFileSync(join(bank, "core/activeProjects.md"), "utf8");
      const first = [];
      const rest = [];
      for (const [, description, label] of activeProjects.matchAll(/^- (.+?) - projects\/generic\/(\S+)/gm)) {
        // First: orgs this repo already has notes in (rehiring after a restart), or whose README names it.
        const folder = join(projects, label);
        const readme = join(folder, "README.md");
        const ours =
          existsSync(join(folder, "local", `lead-notes-${repo}.md`)) ||
          (existsSync(readme) && readFileSync(readme, "utf8").includes(slug));
        (ours ? first : rest).push({ label, description });
      }
      const choice = await ctx.ui.select(`Hire this session as a middle manager in`, [
        ...first,
        ...rest,
        { label: newOrg, description: "a new project folder in the brain bank" },
      ]);
      if (!choice) return;

      let org = choice;
      if (choice === newOrg) {
        const name = (await ctx.ui.input("New org name", "kebab-case, e.g. bp-done-rollout"))?.trim();
        if (!name) return;
        if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return ctx.ui.notify(`"${name}" isn't kebab-case; not hired`, "warning");
        org = name;
      }
      const dir = join(projects, org);
      // Typing the name of a folder that exists joins it, active or not.
      const created = !existsSync(dir);
      if (created && Bun.which("brain")) {
        const made = Bun.spawnSync(["brain", "project", "create", "personal", "generic", org]);
        if (made.exitCode !== 0) {
          return ctx.ui.notify(`brain project create failed: ${made.stderr.toString().trim()}`, "error");
        }
      } else if (created) {
        // The brain CLI is Shopify tooling, on the work Mac only. The personal Mac's bank is plain
        // git, so the folder starts as a README the new manager fills in.
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "README.md"), `# ${org}\n`);
      }

      const local = join(dir, "local");
      mkdirSync(local, { recursive: true });
      // Swimlanes are the names of the org's notes files, lead-notes-<swimlane>.md.
      const lanes = readdirSync(local).flatMap(file => file.match(/^lead-notes-(.+)\.md$/)?.[1] ?? []);
      let swimlane = await ctx.ui.select(`Swimlane in ${org}`, [
        ...lanes.map(label => ({ label, description: "rehire this swimlane's manager" })),
        { label: newSwimlane, description: "e.g. code-review" },
      ]);
      if (!swimlane) return;
      if (swimlane === newSwimlane) {
        const name = (await ctx.ui.input("New swimlane name", "kebab-case, e.g. code-review"))?.trim();
        if (!name) return;
        if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return ctx.ui.notify(`"${name}" isn't kebab-case; not hired`, "warning");
        swimlane = name;
      }

      const notes = join(local, `lead-notes-${swimlane}.md`);
      const watercooler = join(local, "watercooler.md");
      const notesExisted = existsSync(notes);
      const hasRules = existsSync(rules);
      const hasAllHands = existsSync(allHands);
      if (!notesExisted) {
        writeFileSync(
          notes,
          [
            `# Middle manager notes: ${swimlane} in ${org}`,
            "",
            `Hired ${new Date().toLocaleDateString("en-CA")} with /hire. Working notes, not a document: short and current. Read this first after a restart.`,
            "",
            `- Swimlane: ${swimlane}. Hired from ${top}`,
            ...(hasRules ? [`- Rules: ${rules}`] : []),
            `- Watercooler: ${watercooler}`,
            ...(hasAllHands ? [`- All-hands: ${allHands}`] : []),
            "",
            "## Working on",
            "",
            "## Decided",
            "",
            "## Open",
            "",
            "## Waiting on whom",
            "",
          ].join("\n"),
        );
      }
      if (!existsSync(watercooler)) {
        writeFileSync(
          watercooler,
          [
            `# Watercooler: ${org}`,
            "",
            "Where this org's middle managers gossip: one line per thing another swimlane's manager should know, newest at the bottom.",
            "Format: `YYYY-MM-DD HH:MM [swimlane] what happened, and what it means for the others`.",
            "",
          ].join("\n"),
        );
      }
      const peers = readdirSync(local)
        .filter(file => /^lead-notes-.+\.md$/.test(file) && file !== basename(notes))
        .map(file => join(local, file));
      const reading = [
        ...(hasRules ? [`${rules}: how Jeremy wants you to work, including "Middle managers, the watercooler and all-hands".`] : []),
        `Your notes file, ${notes}${notesExisted ? "" : " (new: fill it in as you go)"}. Keep it current after every task, and read it first after a restart.`,
        `The org's README: ${join(dir, "README.md")}.`,
        `The watercooler, ${watercooler}, and the other middle managers' notes: ${peers.join(", ") || "none yet"}.`,
        ...(hasAllHands ? [`All-hands, ${allHands}: botco's company-wide channel, which every org's managers share.`] : []),
      ];

      await pi.setSessionName(`${org} · ${swimlane}`);
      await pi.sendUserMessage(
        [
          `You've been hired as the middle manager for the ${swimlane} swimlane in org ${org}, from ${top}. Each manager in the org owns one swimlane, not a repo, and can act in any repo; stay in yours. Each has its own herdr tab, and Jeremy talks to you directly here.`,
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
        ].join("\n"),
      );
    },
  });
}
