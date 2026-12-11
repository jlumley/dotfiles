// /hire makes this session a middle manager: one long-lived agent per repo on a project, in
// its own herdr tab. It lists the brain bank's active projects, first those this repo already
// has notes in or whose README names it, plus "New project"; names the session
// "<project> · <repo>" for herdr's sidebar; makes the manager's notes file and the project's
// watercooler (the shared log where the managers gossip); then sends the brief. The rules live
// in lead-rules.md. Notes files keep the lead-notes-*.md name that the bank routine reads.
// @ts-nocheck

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const bank = join(homedir(), ".brain/memory-bank/personal");
const projects = join(bank, "projects/generic");
const rules = join(projects, "shepherd/local/lead-rules.md");
const newProject = "New project";

function git(cwd: string, ...args: string[]): string | undefined {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
  return result.exitCode === 0 ? result.stdout.toString().trim() : undefined;
}

export default function (pi) {
  pi.registerCommand("hire", {
    description: "Hire this session as a project's middle manager for its repo",
    handler: async (_args, ctx) => {
      const top = git(ctx.cwd, "rev-parse", "--show-toplevel") ?? ctx.cwd;
      // Project READMEs name repos as owner/name, e.g. Shopify/clickhouse-platform.
      const origin = git(top, "remote", "get-url", "origin")?.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/)?.[1];
      // Named after origin when there is one, so a worktree's manager gets its repo's name, not the folder's.
      const repo = origin?.split("/")[1] ?? basename(top);
      const slug = origin ?? repo;

      // Lines look like "- <name> (<status>) - projects/generic/<folder> - <aliases>".
      const activeProjects = readFileSync(join(bank, "core/activeProjects.md"), "utf8");
      const first = [];
      const rest = [];
      for (const [, description, label] of activeProjects.matchAll(/^- (.+?) - projects\/generic\/(\S+)/gm)) {
        // First: projects this repo already has notes in (rehiring after a restart), or whose README names it.
        const folder = join(projects, label);
        const readme = join(folder, "README.md");
        const ours =
          existsSync(join(folder, "local", `lead-notes-${repo}.md`)) ||
          (existsSync(readme) && readFileSync(readme, "utf8").includes(slug));
        (ours ? first : rest).push({ label, description });
      }
      const choice = await ctx.ui.select(`Hire this session as ${repo}'s middle manager on`, [
        ...first,
        ...rest,
        { label: newProject, description: "make a project folder in the brain bank" },
      ]);
      if (!choice) return;

      let project = choice;
      if (choice === newProject) {
        const name = (await ctx.ui.input("New project folder name", "kebab-case, e.g. bp-done-rollout"))?.trim();
        if (!name) return;
        if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return ctx.ui.notify(`"${name}" isn't kebab-case; not hired`, "warning");
        project = name;
      }
      const dir = join(projects, project);
      // Typing the name of a folder that exists joins it, active or not.
      const created = !existsSync(dir);
      if (created) {
        const made = Bun.spawnSync(["brain", "project", "create", "personal", "generic", project]);
        if (made.exitCode !== 0) {
          return ctx.ui.notify(`brain project create failed: ${made.stderr.toString().trim()}`, "error");
        }
      }

      const local = join(dir, "local");
      mkdirSync(local, { recursive: true });
      const notes = join(local, `lead-notes-${repo}.md`);
      const watercooler = join(local, "watercooler.md");
      const notesExisted = existsSync(notes);
      if (!notesExisted) {
        writeFileSync(
          notes,
          [
            `# Middle manager notes: ${repo} on ${project}`,
            "",
            `Hired ${new Date().toLocaleDateString("en-CA")} with /hire. Working notes, not a document: short and current. Read this first after a restart.`,
            "",
            `- Repo: ${top}`,
            `- Rules: ${rules}`,
            `- Watercooler: ${watercooler}`,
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
            `# Watercooler: ${project}`,
            "",
            "Where this project's middle managers gossip: one line per thing another repo's manager should know, newest at the bottom.",
            "Format: `YYYY-MM-DD HH:MM [repo] what happened, and what it means for the others`.",
            "",
          ].join("\n"),
        );
      }
      const peers = readdirSync(local)
        .filter(file => /^lead-notes-.+\.md$/.test(file) && file !== basename(notes))
        .map(file => join(local, file));

      await pi.setSessionName(`${project} · ${repo}`);
      await pi.sendUserMessage(
        [
          `You've been hired as the middle manager for ${repo} on project ${project}: one long-lived agent per repo on the project, each in its own herdr tab. Jeremy talks to you directly here.`,
          "",
          "Read these now:",
          `1. ${rules}: how Jeremy wants you to work, including "Middle managers and the watercooler".`,
          `2. Your notes file, ${notes}${notesExisted ? "" : " (new: fill it in as you go)"}. Keep it current after every task, and read it first after a restart.`,
          `3. The project: ${join(dir, "README.md")}.`,
          `4. The watercooler, ${watercooler}, and the other middle managers' notes: ${peers.join(", ") || "none yet"}.`,
          ...(created
            ? [
                "",
                `The project is new: ask Jeremy what it is for, then fill in its README.md and add it to ${join(bank, "core/activeProjects.md")} in the format of the lines there.`,
              ]
            : []),
          "",
          "Then reply in at most three lines: what you know about the project, your repo's part in it, and what you are waiting for.",
        ].join("\n"),
      );
    },
  });
}
