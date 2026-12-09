// collie's inbox: hands collie the notes `collie` leaves in ~/.local/state/collie/inbox
// (agent events, reminders, checks) as one message, queued behind any turn in progress, so
// a note never interrupts collie or mixes with what you are typing to it. Also names
// collie's session, which herdr's sidebar shows through herdr-omp-task.ts.
// Every omp session loads this from ~/.omp/agent/extensions (collie/install); it does
// nothing outside collie's own folder.
// @ts-nocheck

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = path.join(os.homedir(), ".local/share/collie");
const inbox = path.join(os.homedir(), ".local/state/collie/inbox");
const pollMs = 2000;
const sessionName = "COLLIE: Chief of staff";

function realpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function deliver(pi) {
  let names: string[];
  try {
    names = fs.readdirSync(inbox).filter((name) => name.endsWith(".txt")).sort();
  } catch (error) {
    if (error.code === "ENOENT") return; // no note yet
    throw error;
  }
  if (names.length === 0) return;
  const files = names.map((name) => path.join(inbox, name));
  const content = files.map((file) => fs.readFileSync(file, "utf8").trim()).join("\n");
  pi.sendMessage(
    { customType: "collie", content, display: true },
    { deliverAs: "followUp", triggerTurn: true },
  );
  for (const file of files) fs.unlinkSync(file);
}

export default function (pi) {
  // Only collie's own omp: started in its folder, and not a nested omp run from one of its
  // shells (those inherit OMPCODE=1).
  if (process.env.OMPCODE === "1" || realpath(process.cwd()) !== realpath(home)) return;

  let timer;
  const nameSession = async () => {
    if (!pi.getSessionName()) await pi.setSessionName(sessionName);
  };

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.agent?.kind !== "main" || !ctx.hasUI) return;
    await nameSession();
    if (timer) ctx.clearTimer(timer);
    timer = ctx.setInterval(() => deliver(pi), pollMs);
  });

  // Naming the session before its first message is saved keeps omp from titling it.
  pi.on("input", async (_event, ctx) => {
    if (ctx.agent?.kind === "main") await nameSession();
  });
}
