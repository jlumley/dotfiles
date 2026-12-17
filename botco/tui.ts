// botco's TUI, run by `botco` with no arguments. One inbox of what is waiting on Jeremy, every
// manager with its state, and a board of their notes, all in vim keys. It only reads data (botco
// list --tsv, each manager's omp session file and notes file) and acts by running botco's own
// verbs (go, restart, archive, hire), so it never decides what is safe to stop: bash does.
//
// Shape: a pure reducer, reduce(state, key) -> { state, effects }, that the tests drive, and a
// small runner at the bottom that reads keys, runs effects and draws. It runs on node 24, which
// runs TypeScript as it is (bun is only on PATH inside omp sessions), so: node: modules only, no
// Bun APIs, no TS-only syntax (enums, namespaces, parameter properties), explicit .ts imports.

import { execFile, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { type FileHandle, open, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------------------------
// Parsers. Everything read from files is sanitised here, because replies and notes are free text
// and a stray escape sequence in one must not reach the terminal.
// ---------------------------------------------------------------------------------------------

function clean(text: string): string {
  return text.replace(/\*\*/g, "").replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim();
}

// "Waiting on you" as a line of its own or the start of a line: plain, bold, a heading, with a
// colon or dash, with or without text after it ("Waiting on you for the OK" is a sentence, not it).
const waitingHeader = /^ {0,3}(?:#{1,6}\s+)?(?:\*\*|__|\*|_)?waiting on you(?:\*\*|__|\*|_)?(?:\s*(?::|[-–—])\s*(?:\*\*|__)?|\s*$)\s*(.*)$/i;
const bullet = /^(\s*)(?:[-*•+]|\d+[.)])\s+(.*)$/;
const nothing = /^(?:nothing|none|no one|n\/a)\b[.!\s]*$/i;

// The asks under the last "Waiting on you" in a reply: each top-level bullet is one ask, with its
// nested bullets and wrapped lines folded into it. Text on the header line is an ask too. The
// list ends at the first line that is neither blank, a bullet, nor indented.
export function waitingOnYou(reply: string): string[] {
  const lines = reply.split(/\r?\n/).map(line => line.replace(/\t/g, "    "));
  let at = -1;
  let inline = "";
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = waitingHeader.exec(lines[i]);
    if (m) {
      at = i;
      inline = m[1];
      break;
    }
  }
  if (at < 0) return [];
  const asks: string[] = inline ? [inline] : [];
  let base = -1;
  for (const line of lines.slice(at + 1)) {
    if (!line.trim()) continue;
    const b = bullet.exec(line);
    if (b && (base < 0 || b[1].length < base + 2)) {
      if (base < 0) base = b[1].length;
      asks.push(b[2]);
      continue;
    }
    const indented = /^ {2,}\S/.test(line);
    if (!indented || (!b && base < 0 && asks.length === 0)) break;
    if (asks.length) asks[asks.length - 1] += " " + (b ? b[2] : line.trim());
  }
  const out = asks.map(clean).filter(Boolean);
  return out.length === 1 && nothing.test(out[0]) ? [] : out;
}

interface SessionEntry {
  type?: string;
  message?: { role?: string; content?: string | { type?: string; text?: string }[] };
}

// The text of the last user or assistant message of an omp session, which is what omp's herdr
// extension looks at for "needs you": null when that last one is the user's (so it is answered),
// undefined when these lines hold no such message.
export function lastReplyText(lines: string[]): string | null | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"role"')) continue;
    let entry: SessionEntry | null;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role === "user") return null;
    if (message?.role !== "assistant") continue;
    const content = message.content;
    if (typeof content === "string") return content;
    return (Array.isArray(content) ? content : []).map(block => (block?.type === "text" && typeof block.text === "string" ? block.text : "")).join("\n");
  }
  return undefined;
}

// The open asks of a manager's last reply, read from the end of its session file: files run to
// megabytes, so it reads a quarter megabyte at the end and widens only if that holds no message.
export async function sessionAsks(file: string): Promise<string[]> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(file, "r");
    const { size } = await handle.stat();
    for (let want = 256 * 1024; ; want *= 4) {
      const start = Math.max(0, size - want);
      const buf = Buffer.alloc(size - start);
      await handle.read(buf, 0, buf.length, start);
      const lines = buf.toString("utf8").split("\n");
      if (start > 0) lines.shift(); // cut in the middle of a line
      const text = lastReplyText(lines);
      if (text !== undefined) return text === null ? [] : waitingOnYou(text);
      if (start === 0 || want > 64 * 1024 * 1024) return [];
    }
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => {});
  }
}

export interface Notes {
  needs: string[];
  blocked: string[];
  working: string[];
  open: string[];
}

// A manager's notes file as the board wants it: the top-level lines under "## Working on" and
// "## Open", and under "## Waiting on whom" those that start with Jeremy (after the bullet and any
// bold; they need him) and the rest (blocked on others), skipping "Nothing". A line that only
// mentions him mid-sentence is someone else's wait. Sections may carry a suffix ("## Open (refreshed ...)").
export function parseNotes(markdown: string): Notes {
  const notes: Notes = { needs: [], blocked: [], working: [], open: [] };
  let section: "" | "working" | "open" | "waiting" = "";
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = /^##\s+(.*?)\s*$/.exec(line);
    if (heading) {
      const title = heading[1];
      section = /^working on\b/i.test(title) ? "working" : /^open\b/i.test(title) ? "open" : /^waiting on whom\b/i.test(title) ? "waiting" : "";
      continue;
    }
    if (!section || !line.trim() || /^\s/.test(line) || /^#{1,6}\s/.test(line) || /^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) continue;
    const m = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    const text = clean(m ? m[1] : line);
    if (!text) continue;
    if (section === "waiting") {
      if (/^(?:nothing|none)\b/i.test(text)) continue;
      (/^jeremy\b/i.test(text) ? notes.needs : notes.blocked).push(text);
    } else {
      notes[section].push(text);
    }
  }
  return notes;
}

export interface Manager {
  name: string;
  org: string;
  swimlane: string;
  file: string;
  notes: string;
  tab: string;
  at: string;
  state: string;
}

export const STATES = ["needs you", "blocked", "working", "idle", "done", "closed", "unknown"];

// One manager per line of `botco list --tsv`: name, session file, cwd, last write, notes file,
// tab, pane, herdr state, needs. Sorted by state (stable, so each state keeps botco's newest-first
// order). A line that isn't a manager is skipped.
export function parseManagers(tsv: string): Manager[] {
  const out: Manager[] = [];
  for (const line of tsv.split("\n")) {
    const f = line.split("\t");
    const name = clean(f[0] ?? "");
    const at = name.lastIndexOf(" · ");
    if (at < 0) continue;
    const status = f[7] ?? "";
    const state = status === "closed" ? "closed" : f[8] ? "needs you" : ["blocked", "working", "idle", "done"].includes(status) ? status : "unknown";
    out.push({ name, org: name.slice(0, at), swimlane: name.slice(at + 3), file: f[1] ?? "", notes: f[4] ?? "", tab: clean(f[5] ?? ""), at: f[3] ?? "", state });
  }
  return out
    .map((m, i) => [m, i] as const)
    .sort((a, b) => STATES.indexOf(a[0].state) - STATES.indexOf(b[0].state) || a[1] - b[1])
    .map(([m]) => m);
}

// ---------------------------------------------------------------------------------------------
// Keys. Raw terminal input becomes names: "j", "G", ":" and other printable characters as
// themselves; "esc", "enter", "backspace", "tab", "up", "down", "left", "right", "home", "end",
// "pageup", "pagedown", "delete", "ctrl-a".."ctrl-z". Sequences we don't know are dropped whole,
// so a stray ctrl-arrow never types "[1;5C" into the search line.
// ---------------------------------------------------------------------------------------------

const arrows: Record<string, string> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };
const tildes: Record<string, string> = { "1": "home", "3": "delete", "4": "end", "5": "pageup", "6": "pagedown", "7": "home", "8": "end" };

function plainKey(ch: string): string {
  const cp = ch.codePointAt(0)!;
  if (ch === "\r" || ch === "\n") return "enter";
  if (ch === "\t") return "tab";
  if (ch === "\x7f" || ch === "\b") return "backspace";
  if (cp >= 1 && cp <= 26) return "ctrl-" + String.fromCharCode(96 + cp);
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return "";
  return ch;
}

// `rest` is an escape sequence that isn't complete yet: keep it and add the next input. Only
// the runner knows whether the next input is coming, so it turns a lone ESC left in `rest` into
// "esc" after a short wait.
export function parseKeys(input: string): { keys: string[]; rest: string } {
  const keys: string[] = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] !== "\x1b") {
      const ch = String.fromCodePoint(input.codePointAt(i)!);
      i += ch.length;
      const key = plainKey(ch);
      if (key) keys.push(key);
      continue;
    }
    if (i + 1 >= input.length) return { keys, rest: input.slice(i) };
    const next = input[i + 1];
    if (next === "\x1b") {
      keys.push("esc");
      i += 1;
    } else if (next === "[") {
      let j = i + 2;
      while (j < input.length && input.charCodeAt(j) >= 0x30 && input.charCodeAt(j) <= 0x3f) j++;
      const params = input.slice(i + 2, j);
      while (j < input.length && input.charCodeAt(j) >= 0x20 && input.charCodeAt(j) <= 0x2f) j++;
      if (j >= input.length) return { keys, rest: input.slice(i) };
      const final = input[j];
      if (final === "~") {
        const key = tildes[params.split(";")[0]];
        if (key && !params.includes(";")) keys.push(key);
      } else if (arrows[final] && (params === "" || params === "1")) {
        keys.push(arrows[final]);
      }
      i = j + 1;
    } else if (next === "O") {
      if (i + 2 >= input.length) return { keys, rest: input.slice(i) };
      if (arrows[input[i + 2]]) keys.push(arrows[input[i + 2]]);
      i += 3;
    } else {
      i += 1 + String.fromCodePoint(input.codePointAt(i + 1)!).length; // alt+key: not a key we use
    }
  }
  return { keys, rest: "" };
}

// ---------------------------------------------------------------------------------------------
// State and reducer.
// ---------------------------------------------------------------------------------------------

export type View = "inbox" | "managers" | "board";
export const VIEWS: View[] = ["inbox", "managers", "board"];
const viewTitle: Record<View, string> = { inbox: "Inbox", managers: "Managers", board: "Board" };

export type Group = "needs" | "blocked" | "working" | "open";
export const GROUPS: { id: Group; title: string }[] = [
  { id: "needs", title: "Needs you" },
  { id: "blocked", title: "Blocked on others" },
  { id: "working", title: "Working" },
  { id: "open", title: "Open" },
];

// A selectable line. Inbox: one ask. Managers: one manager (text is its state). Board: one note.
export interface Row {
  name: string;
  text: string;
  group?: Group;
  manager?: Manager;
}

// stage 0: nothing read yet; 1: managers known (their state); 2: asks and notes read too.
export interface Data {
  stage: 0 | 1 | 2;
  error: string;
  managers: Manager[];
  asks: Row[];
  board: Row[];
}

export const noData: Data = { stage: 0, error: "", managers: [], asks: [], board: [] };

export type Effect =
  | { type: "quit" }
  | { type: "yank"; text: string }
  | { type: "run"; label: string; steps: string[][]; after: "quit" | "refresh" };

export interface State {
  view: View;
  prev: View | null;
  data: Data;
  cursor: Record<View, number>; // index among the selectable rows
  top: Record<View, number>; // first line shown (board lines include its headers)
  width: number;
  height: number;
  count: string;
  op: "" | "d" | "g";
  mode: "normal" | "search" | "command" | "confirm";
  input: string; // the search or command line
  origin: number; // where the cursor was when the search began
  search: string; // the last search
  marked: boolean; // the last search's matches are lit; esc and h turn that off, n and N back on
  confirm: { text: string; effect: Effect } | null;
  message: string;
  error: boolean;
  busy: string; // what a running botco verb is doing, "" when none
}

export interface Result {
  state: State;
  effects: Effect[];
}

export function initial(width = 80, height = 24): State {
  return {
    view: "inbox",
    prev: null,
    data: noData,
    cursor: { inbox: 0, managers: 0, board: 0 },
    top: { inbox: 0, managers: 0, board: 0 },
    width,
    height,
    count: "",
    op: "",
    mode: "normal",
    input: "",
    origin: 0,
    search: "",
    marked: false,
    confirm: null,
    message: "",
    error: false,
    busy: "",
  };
}

// What the three views list, from what was read: asks in manager order, board notes in group order.
export function buildData(managers: Manager[], details: { asks: string[]; notes: Notes }[], stage: 1 | 2, error = ""): Data {
  const asks: Row[] = [];
  const board: Row[] = [];
  if (stage === 2) {
    managers.forEach((m, i) => details[i].asks.forEach(text => asks.push({ name: m.name, text })));
    for (const g of GROUPS) {
      managers.forEach((m, i) => details[i].notes[g.id].forEach(text => board.push({ name: m.name, text, group: g.id })));
    }
  }
  return { stage, error, managers, asks, board };
}

export function rowsOf(data: Data, view: View): Row[] {
  if (view === "inbox") return data.asks;
  if (view === "board") return data.board;
  return data.managers.map(m => ({ name: m.name, text: m.state, manager: m }));
}

export interface Model {
  managers: { name: string; org: string; swimlane: string; state: string; needs: boolean; tab: string; notes: string; session: string }[];
  inbox: { name: string; ask: string }[];
  board: { group: Group | undefined; name: string; text: string }[];
  error?: string;
}

// The model as `botco json` prints it for other front ends: the managers, the asks and the board
// notes in the order the TUI shows them. "error" is there only when the load failed.
export function modelJson(data: Data): Model {
  return {
    managers: data.managers.map(m => ({ name: m.name, org: m.org, swimlane: m.swimlane, state: m.state, needs: m.state === "needs you", tab: m.tab, notes: m.notes, session: m.file })),
    inbox: data.asks.map(r => ({ name: r.name, ask: r.text })),
    board: data.board.map(r => ({ group: r.group, name: r.name, text: r.text })),
    ...(data.error ? { error: data.error } : {}),
  };
}

function rowKey(view: View, row: Row): string {
  return view === "managers" ? row.name : row.name + "\n" + row.text;
}

// What a search matches against: what the row shows.
export function rowText(view: View, row: Row): string {
  if (view === "managers") return `${row.name} ${row.text} ${row.manager?.tab ?? ""}`;
  return `${row.name} ${row.text}`;
}

export type Line = { header: Group; count: number } | { row: number };

// The lines of a view top to bottom: its rows, and on the board each group's header before its rows.
export function layout(s: State, view: View): Line[] {
  const rows = rowsOf(s.data, view);
  if (view !== "board") return rows.map((_, row) => ({ row }));
  const lines: Line[] = [];
  for (const g of GROUPS) {
    const mine = rows.flatMap((r, i) => (r.group === g.id ? [i] : []));
    lines.push({ header: g.id, count: mine.length });
    for (const row of mine) lines.push({ row });
  }
  return lines;
}

function listHeight(s: State): number {
  return Math.max(1, s.height - 2);
}

// Keeps every view's cursor on a row and its window around the cursor.
function settle(s: State): State {
  const cursor = { ...s.cursor };
  const top = { ...s.top };
  for (const v of VIEWS) {
    const n = rowsOf(s.data, v).length;
    cursor[v] = Math.max(0, Math.min(cursor[v], n - 1));
    const lines = layout(s, v);
    const at = Math.max(0, lines.findIndex(l => "row" in l && l.row === cursor[v]));
    // on the board a group's first row brings its header into view too
    const first = at - (v === "board" && at > 0 && "header" in lines[at - 1] ? 1 : 0);
    const h = listHeight(s);
    let t = top[v];
    if (first < t) t = first;
    if (at >= t + h) t = at - h + 1;
    top[v] = Math.max(0, Math.min(t, Math.max(0, lines.length - h)));
  }
  return { ...s, cursor, top };
}

export function setSize(s: State, width: number, height: number): State {
  return settle({ ...s, width, height });
}

// New data: each view keeps its cursor on the row it was on, when that row is still there.
export function setData(s: State, data: Data): State {
  const cursor = { ...s.cursor };
  for (const v of VIEWS) {
    const old = rowsOf(s.data, v)[s.cursor[v]];
    if (!old) continue;
    const at = rowsOf(data, v).findIndex(r => rowKey(v, r) === rowKey(v, old));
    if (at >= 0) cursor[v] = at;
  }
  return settle({ ...s, data, cursor });
}

export function setBusy(s: State, label: string): State {
  return { ...s, busy: label };
}

// A message from the runner (a verb finished, a yank failed), shown until the next key.
export function notify(s: State, message: string, error = false): State {
  return { ...s, message, error };
}

export function current(s: State): Row | undefined {
  return rowsOf(s.data, s.view)[s.cursor[s.view]];
}

// 1, 2 or 3 alone is both a view and the start of a count (10G, 2gt): the runner sends "timeout"
// shortly after it when nothing follows, as vim does for a key that starts a mapping too.
export function wantsTimeout(s: State): boolean {
  return s.mode === "normal" && s.op === "" && /^[123]$/.test(s.count);
}

const stay = (state: State): Result => ({ state, effects: [] });
const say = (s: State, message: string, error = false): Result => stay({ ...s, message, error });

function moveTo(s: State, index: number): State {
  const n = rowsOf(s.data, s.view).length;
  if (!n) return s;
  return { ...s, cursor: { ...s.cursor, [s.view]: Math.max(0, Math.min(index, n - 1)) } };
}

function showView(s: State, view: View): State {
  return view === s.view ? s : { ...s, prev: s.view, view };
}

// Case-insensitive unless the pattern has a capital, as in vim's smartcase.
export function matches(text: string, pattern: string): boolean {
  return pattern === pattern.toLowerCase() ? text.toLowerCase().includes(pattern) : text.includes(pattern);
}

// The first row matching from `start` in direction `dir` (1 or -1), wrapping round; -1 for none.
function find(s: State, pattern: string, start: number, dir: 1 | -1): number {
  const rows = rowsOf(s.data, s.view);
  for (let k = 0; k < rows.length; k++) {
    const i = (((start + dir * k) % rows.length) + rows.length) % rows.length;
    if (matches(rowText(s.view, rows[i]), pattern)) return i;
  }
  return -1;
}

// Starts a verb. It is marked running here, in the reducer, so a second key in the same read of
// the keyboard ("rr") is refused instead of starting the verb twice.
function run(s: State, effect: Effect & { type: "run" }): Result {
  if (s.busy) return say(s, `${s.busy}: wait for it to finish`, true);
  return { state: { ...s, busy: effect.label }, effects: [effect] };
}

type Verb = "go" | "restart" | "archive";

function act(s: State, verb: Verb): Result {
  const row = current(s);
  if (!row) return say(s, "nothing selected");
  const { name } = row;
  if (verb === "go") return run(s, { type: "run", label: `opening ${name}`, steps: [["go", name]], after: "quit" });
  if (verb === "restart") return run(s, { type: "run", label: `restarting ${name}`, steps: [["restart", name]], after: "refresh" });
  const effect: Effect = { type: "run", label: `archiving ${name}`, steps: [["archive", name]], after: "refresh" };
  // like bash's own prompt, which the TUI's verbs never reach (they have no terminal): the org
  // goes too when this is its last manager
  const org = name.slice(0, name.lastIndexOf(" · "));
  const last = s.data.managers.filter(m => m.org === org).length === 1;
  const text = last ? `Archive ${name}? It's ${org}'s last manager: the org moves to history. [y/N]` : `Archive ${name}? [y/N]`;
  return stay({ ...s, mode: "confirm", confirm: { text, effect } });
}

function hire(s: State, org: string, swimlane: string): Result {
  const name = `${org} · ${swimlane}`;
  return run(s, { type: "run", label: `hiring ${name}`, steps: [["hire", org, swimlane], ["go", name]], after: "quit" });
}

function normal(s: State, key: string): Result {
  if (key === "ctrl-c") return { state: s, effects: [{ type: "quit" }] };
  if (key === "timeout") return wantsTimeout(s) ? stay(showView(clearPending(s), VIEWS[Number(s.count) - 1])) : stay(s);
  const typed = s.count;
  const n = typed ? Number(typed) : 0;
  const op = s.op;
  s = { ...clearPending(s), message: "", error: false };
  const rows = rowsOf(s.data, s.view);
  const at = s.cursor[s.view];

  if (op) {
    if (op === "d" && key === "d") return s.view === "managers" ? act(s, "archive") : say(s, "archive works in the Managers view (gt)");
    if (op === "g" && key === "g") return stay(moveTo(s, n ? n - 1 : 0));
    if (op === "g" && key === "t") return stay(n ? (n <= VIEWS.length ? showView(s, VIEWS[n - 1]) : s) : showView(s, VIEWS[(VIEWS.indexOf(s.view) + 1) % VIEWS.length]));
    if (op === "g" && key === "T") return stay(showView(s, VIEWS[(((VIEWS.indexOf(s.view) - (n || 1)) % VIEWS.length) + VIEWS.length) % VIEWS.length]));
    return stay(s); // esc, or a key that completes nothing, cancels the operator
  }
  if (key.length === 1 && key >= "0" && key <= "9") {
    if (!n && key === "0") return stay(s);
    return stay({ ...s, count: (typed + key).slice(0, 4) });
  }
  switch (key) {
    case "esc":
    case "h":
      if (n) return stay(s);
      if (s.marked) return stay({ ...s, marked: false });
      return stay(key === "h" && s.prev ? showView(s, s.prev) : s);
    case "j":
    case "down":
      return stay(moveTo(s, at + (n || 1)));
    case "k":
    case "up":
      return stay(moveTo(s, at - (n || 1)));
    case "G":
      return stay(moveTo(s, n ? n - 1 : rows.length - 1));
    case "home":
      return stay(moveTo(s, 0));
    case "end":
      return stay(moveTo(s, rows.length - 1));
    case "ctrl-d":
      return stay(moveTo(s, at + Math.max(1, Math.floor(listHeight(s) / 2))));
    case "ctrl-u":
      return stay(moveTo(s, at - Math.max(1, Math.floor(listHeight(s) / 2))));
    case "pagedown":
      return stay(moveTo(s, at + listHeight(s)));
    case "pageup":
      return stay(moveTo(s, at - listHeight(s)));
    case "g":
    case "d":
      return stay({ ...s, op: key, count: typed });
    case "l":
    case "right":
    case "enter":
      return act(s, "go");
    case "y": {
      const row = current(s);
      if (!row) return say(s, "nothing selected");
      const text = s.view === "managers" ? row.name : row.text;
      return { state: { ...s, message: `yanked: ${text}`, error: false }, effects: [{ type: "yank", text }] };
    }
    case "r":
      return s.view === "managers" ? act(s, "restart") : say(s, "restart works in the Managers view (gt)");
    case "o":
      return stay({ ...s, mode: "command", input: "hire " });
    case "/":
      return stay({ ...s, mode: "search", input: "", origin: at });
    case ":":
      return stay({ ...s, mode: "command", input: "" });
    case "n":
    case "N":
      return searchNext(s, key === "n" ? 1 : -1, n || 1);
    case "q":
      return { state: s, effects: [{ type: "quit" }] };
    default:
      return stay(s);
  }
}

function clearPending(s: State): State {
  return { ...s, count: "", op: "" };
}

function searchNext(s: State, dir: 1 | -1, times: number): Result {
  if (!s.search) return say(s, "no previous search", true);
  s = { ...s, marked: true };
  let at = s.cursor[s.view];
  for (let k = 0; k < times; k++) {
    const hit = find(s, s.search, at + dir, dir);
    if (hit < 0) return say(s, `pattern not found: ${s.search}`, true);
    at = hit;
  }
  return stay(moveTo(s, at));
}

// Edits the search or command line the way vim's does: backspace, ctrl-u (all of it), ctrl-w (a word).
function editLine(input: string, key: string): string | null {
  if ([...key].length === 1) return input + key;
  if (key === "backspace") return [...input].slice(0, -1).join("");
  if (key === "ctrl-u") return "";
  if (key === "ctrl-w") return input.replace(/\S+\s*$|\s+$/, "");
  return null;
}

function close(s: State): State {
  return { ...s, mode: "normal", input: "" };
}

function searching(s: State, key: string): Result {
  if (key === "esc" || key === "ctrl-c" || (key === "backspace" && s.input === "")) return stay(moveTo(close(s), s.origin));
  if (key === "enter") {
    const repeat = s.input === ""; // an empty line repeats the last search, from the next row
    const pattern = s.input || s.search;
    s = close(s);
    if (!pattern) return stay(s);
    s = { ...s, search: pattern, marked: true };
    // a typed pattern has the cursor on its first match already
    const hit = find(s, pattern, s.cursor[s.view] + (repeat ? 1 : 0), 1);
    return hit < 0 ? say(moveTo(s, s.origin), `pattern not found: ${pattern}`, true) : stay(moveTo(s, hit));
  }
  const input = editLine(s.input, key);
  if (input === null) return stay(s);
  const hit = input ? find(s, input, s.origin, 1) : -1; // incremental: from where the search began
  return stay(moveTo({ ...s, input }, hit < 0 ? s.origin : hit));
}

function command(s: State, key: string): Result {
  if (key === "esc" || key === "ctrl-c") return stay(close(s));
  if (key === "backspace" && s.input === "") return stay(close(s));
  if (key !== "enter") {
    const input = editLine(s.input, key);
    return stay(input === null ? s : { ...s, input });
  }
  const line = s.input.trim();
  s = close(s);
  const [word, ...args] = line.split(/\s+/);
  if (!line) return stay(s);
  if (/^\d+$/.test(word)) return stay(moveTo(s, Number(word) - 1));
  switch (word) {
    case "q":
    case "quit":
    case "q!":
      return { state: s, effects: [{ type: "quit" }] };
    case "open":
      return act(s, "go");
    case "restart":
      return act(s, "restart");
    case "archive":
      return act(s, "archive");
    case "hire":
      return args.length === 2 ? hire(s, args[0], args[1]) : say(s, "usage: :hire <org> <swimlane>", true);
    default:
      return say(s, `not a command: ${word}`, true);
  }
}

function confirming(s: State, key: string): Result {
  const effect = s.confirm!.effect;
  s = { ...s, mode: "normal", confirm: null };
  if (key === "y" || key === "Y") return run(s, effect as Effect & { type: "run" });
  return say(s, "nothing archived");
}

export function reduce(s: State, key: string): Result {
  const r = s.mode === "search" ? searching(s, key) : s.mode === "command" ? command(s, key) : s.mode === "confirm" ? confirming(s, key) : normal(s, key);
  return { state: settle(r.state), effects: r.effects };
}

// ---------------------------------------------------------------------------------------------
// Drawing. One string per frame, written in one go. Colours are everforest (the palette in
// herdr/config.toml and kitty), as 24-bit colour.
// ---------------------------------------------------------------------------------------------

const c = (r: number, g: number, b: number) => `38;2;${r};${g};${b}`;
const FG = c(211, 198, 170);
const GREY = c(133, 146, 137);
const FAINT = c(122, 132, 120);
const GREEN = c(167, 192, 128);
const YELLOW = c(219, 188, 127);
const RED = c(230, 126, 128);
const BLUE = c(127, 187, 179);
const ORANGE = c(230, 152, 117);
const SELECTED = "48;2;61;72;77";
const BAR = "48;2;52;63;68";
const FOUND = `30;48;2;219;188;127`;

const stateLook: Record<string, [string, string]> = {
  "needs you": [`1;${ORANGE}`, "◆"],
  blocked: [RED, "■"],
  working: [YELLOW, "●"],
  idle: [GREEN, "○"],
  done: [BLUE, "✓"],
  closed: [FAINT, "·"],
  unknown: [GREY, "?"],
};
const groupLook: Record<Group, string> = { needs: `1;${ORANGE}`, blocked: `1;${RED}`, working: `1;${YELLOW}`, open: `1;${BLUE}` };

type Seg = [style: string, text: string];

// How many terminal columns a character takes: 0 for marks, 2 for CJK and emoji.
export function charWidth(ch: string): number {
  const cp = ch.codePointAt(0)!;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x20e3) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += charWidth(ch);
  return w;
}

// The part of `text` that fits in `w` columns.
function head(text: string, w: number): string {
  let out = "";
  let used = 0;
  for (const ch of text) {
    const cw = charWidth(ch);
    if (used + cw > w) break;
    out += ch;
    used += cw;
  }
  return out;
}

// Segments cut to `w` columns, ending in … when something was cut.
function clip(segs: Seg[], w: number): Seg[] {
  if (segs.reduce((n, [, t]) => n + textWidth(t), 0) <= w) return segs;
  const out: Seg[] = [];
  let left = Math.max(0, w - 1);
  for (const [style, text] of segs) {
    const part = head(text, left);
    if (part) out.push([style, part]);
    left -= textWidth(part);
    if (part !== text) break;
  }
  out.push([out.length ? out[out.length - 1][0] : "", "…"]);
  return out;
}

// One screen line of exactly `w` columns, `bg` behind all of it.
function paint(segs: Seg[], w: number, bg = ""): string {
  const shown = clip(segs, w);
  const sgr = (style: string) => `\x1b[0${bg ? ";" + bg : ""}${style ? ";" + style : ""}m`;
  const used = shown.reduce((n, [, t]) => n + textWidth(t), 0);
  return shown.map(([style, text]) => sgr(style) + text).join("") + sgr("") + " ".repeat(Math.max(0, w - used)) + "\x1b[0m";
}

// Splits segments so every occurrence of the search pattern stands out.
function highlight(segs: Seg[], pattern: string): Seg[] {
  if (!pattern) return segs;
  const fold = pattern === pattern.toLowerCase();
  const out: Seg[] = [];
  for (const [style, text] of segs) {
    const hay = fold ? text.toLowerCase() : text;
    if (hay.length !== text.length || !hay.includes(pattern)) {
      out.push([style, text]);
      continue;
    }
    let from = 0;
    for (let at = hay.indexOf(pattern); at >= 0; at = hay.indexOf(pattern, from)) {
      if (at > from) out.push([style, text.slice(from, at)]);
      out.push([FOUND, text.slice(at, at + pattern.length)]);
      from = at + pattern.length;
    }
    if (from < text.length) out.push([style, text.slice(from)]);
  }
  return out;
}

function pad(text: string, w: number): string {
  return text + " ".repeat(Math.max(0, w - textWidth(text)));
}

function rowSegs(s: State, row: Row, widest: number): Seg[] {
  if (s.view === "managers") {
    const [style, symbol] = stateLook[row.text] ?? stateLook.unknown;
    const m = row.manager!;
    return [
      [style, pad(`${symbol} ${row.text}`, 11)],
      ["", "  "],
      [GREEN, pad(row.name, widest)],
      ["", "  "],
      [GREY, m.tab ? `tab "${m.tab}"` : ""],
      [FAINT, m.at ? `  ${m.at}` : ""],
    ];
  }
  return [
    [GREEN, pad(row.name, widest)],
    ["", "  "],
    [FG, row.text],
  ];
}

const hints: Record<View, string> = {
  inbox: "j/k move · enter go · y yank · gt views · / search · : command · q quit",
  managers: "j/k move · enter open · o hire · r restart · dd archive · y yank · gt views · q quit",
  board: "j/k move · enter open · y yank · gt views · / search · : command · q quit",
};

function headerLine(s: State): string {
  const count = (v: View) => (s.data.stage === 0 || (s.data.stage === 1 && v !== "managers") ? "…" : String(rowsOf(s.data, v).length));
  const segs: Seg[] = [];
  for (const v of VIEWS) {
    const label = ` ${viewTitle[v]} ${count(v)} `;
    segs.push(v === s.view ? [`1;${GREEN};${SELECTED}`, label] : [GREY, label]);
    segs.push(["", " "]);
  }
  return paint(segs, s.width, BAR);
}

function statusLine(s: State): string {
  const cursorBlock: Seg = ["7", " "];
  if (s.mode === "search") return paint([[YELLOW, "/"], [FG, s.input], cursorBlock], s.width);
  if (s.mode === "command") return paint([[YELLOW, ":"], [FG, s.input], cursorBlock], s.width);
  if (s.mode === "confirm") return paint([[`1;${YELLOW}`, s.confirm!.text]], s.width);
  const total = rowsOf(s.data, s.view).length;
  const right = [s.count + s.op, total ? `${s.cursor[s.view] + 1}/${total}` : ""].filter(Boolean).join("  ");
  const room = Math.max(0, s.width - textWidth(right) - 2);
  const left: Seg[] = s.message ? [[s.error ? RED : GREEN, s.message]] : s.busy ? [[YELLOW, `${s.busy}…`]] : s.data.error ? [[RED, s.data.error]] : [[FAINT, hints[s.view]]];
  const shown = clip(left, room);
  const used = shown.reduce((n, [, t]) => n + textWidth(t), 0);
  return paint([...shown, ["", " ".repeat(Math.max(1, s.width - used - textWidth(right) - 1))], [GREY, right]], s.width);
}

export function frame(s: State): string {
  const out = [headerLine(s)];
  const rows = rowsOf(s.data, s.view);
  const lines = layout(s, s.view);
  const widest = Math.min(Math.max(10, Math.floor(s.width / 2)), rows.reduce((n, r) => Math.max(n, textWidth(r.name)), 0));
  const loading = s.data.stage === 0 || (s.data.stage === 1 && s.view !== "managers");
  const h = listHeight(s);
  for (let i = 0; i < h; i++) {
    const line = lines[s.top[s.view] + i];
    if (!line) {
      const msg = i === 0 && s.view !== "board" && !rows.length ? (loading ? "loading…" : s.view === "inbox" ? "Nothing is waiting on you." : "No managers. o hires one.") : "";
      out.push(paint(msg ? [[FAINT, " " + msg]] : [], s.width));
    } else if ("header" in line) {
      const title = GROUPS.find(g => g.id === line.header)!.title;
      out.push(paint([[groupLook[line.header], ` ${title}`], [FAINT, ` ${loading ? "…" : line.count}`]], s.width));
    } else {
      const row = rows[line.row];
      const selected = line.row === s.cursor[s.view];
      const segs = highlight(rowSegs(s, row, widest), s.marked ? s.search : "");
      out.push(paint([["", s.view === "board" ? "   " : " "], ...segs], s.width, selected ? SELECTED : ""));
    }
  }
  out.push(statusLine(s));
  return out.slice(-s.height).join("\r\n");
}

// ---------------------------------------------------------------------------------------------
// The runner: terminal set-up, keys in, effects out, frames drawn.
// ---------------------------------------------------------------------------------------------

const botco = join(dirname(dirname(fileURLToPath(import.meta.url))), "bin", "botco");

function lastLine(text: string): string {
  const lines = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n").map(clean).filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

function readManagers(): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(botco, ["list", "--tsv"], { maxBuffer: 16 * 1024 * 1024, timeout: 60000, encoding: "utf8" }, (err, stdout, stderr) => {
    if (err) reject(new Error(lastLine(String(stderr)) || err.message));
    else resolve(stdout);
  });
  return promise;
}

async function readNotes(file: string): Promise<Notes> {
  try {
    return parseNotes(await readFile(file, "utf8"));
  } catch {
    return parseNotes("");
  }
}

// What each manager's session and notes file say, in the order of the managers; never rejects.
function readDetails(managers: Manager[]): Promise<{ asks: string[]; notes: Notes }[]> {
  return Promise.all(managers.map(async m => ({ asks: m.file ? await sessionAsks(m.file) : [], notes: m.notes ? await readNotes(m.notes) : parseNotes("") })));
}

// `tui.ts --json`: loads what the TUI loads, prints it as one JSON object and exits; no terminal
// needed. A failed load still prints valid JSON, with an "error" and whatever did load.
async function printJson(): Promise<void> {
  let managers: Manager[] = [];
  let error = "";
  try {
    managers = parseManagers(await readManagers());
  } catch (err) {
    error = `can't list managers: ${(err as Error).message}`;
  }
  process.stdout.write(JSON.stringify(modelJson(buildData(managers, await readDetails(managers), 2, error))) + "\n");
}

interface Outcome {
  ok: boolean;
  last: string;
  log?: string; // where its output is kept, when it failed
}

// A botco verb in its own session with its output in a file: it can take minutes (it waits for a
// manager to go quiet) and must run to its end even when the popup is closed, since stopping a
// restart half way would leave a manager's tab without its omp. So the verb deletes its own file
// when it succeeds, after sending its last lines up a pipe (fd 3, which the verb itself doesn't
// get) if anyone is still listening; on failure the file stays, for the status line to point at.
const wrap = '"$@" 3>&- && { tail -n 20 -- "$0" >&3 2>/dev/null; rm -f -- "$0"; }';
let jobs = 0;
function runVerb(args: string[]): Promise<Outcome> {
  const { promise, resolve } = Promise.withResolvers<Outcome>();
  const log = join(tmpdir(), `botco-tui-${process.pid}-${++jobs}.log`);
  try {
    const fd = openSync(log, "w", 0o600);
    const child = spawn("/bin/sh", ["-c", wrap, log, botco, ...args], { detached: true, stdio: ["ignore", fd, fd, "pipe"] });
    closeSync(fd);
    const said: Buffer[] = [];
    child.stdio[3]?.on("data", (chunk: Buffer) => said.push(chunk)).on("error", () => {});
    child.on("error", err => {
      rmSync(log, { force: true });
      resolve({ ok: false, last: err.message });
    });
    child.on("close", code => {
      if (code === 0) return resolve({ ok: true, last: lastLine(Buffer.concat(said).toString("utf8")) });
      let out = "";
      try {
        out = readFileSync(log, "utf8");
      } catch {}
      resolve({ ok: false, last: lastLine(out), log });
    });
  } catch (err) {
    resolve({ ok: false, last: (err as Error).message });
  }
  return promise;
}

function pbcopy(text: string): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  try {
    const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve(false));
    child.on("close", code => resolve(code === 0));
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  } catch {
    resolve(false);
  }
  return promise;
}

const enterScreen = "\x1b[?1049h\x1b[?7l\x1b[?25l\x1b[2J";
const leaveScreen = "\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l";

function main(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("botco: the TUI needs a terminal; botco list works without one");
    process.exit(2);
  }

  // Whatever ends the program, cooked mode, the cursor and the main screen come back first.
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    try {
      process.stdin.setRawMode(false);
    } catch {}
    try {
      writeSync(1, leaveScreen);
    } catch {}
  };
  process.on("exit", restore);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.on(signal, () => {
      restore();
      process.exit(code);
    });
  }
  const crash = (err: unknown) => {
    restore();
    console.error(err);
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
  process.stdout.on("error", () => process.exit(1));

  const quit = (code = 0) => {
    restore();
    process.exit(code);
  };

  let state = initial(process.stdout.columns || 80, process.stdout.rows || 24);
  let shown = "";
  const draw = (force = false) => {
    const next = frame(state);
    if (next === shown && !force) return;
    shown = next;
    process.stdout.write((force ? "\x1b[2J" : "") + "\x1b[H" + next);
  };

  // Reads everything again; a read that finishes after a newer one started is dropped.
  let generation = 0;
  const load = async () => {
    const mine = ++generation;
    let managers: Manager[];
    try {
      managers = parseManagers(await readManagers());
    } catch (err) {
      if (mine !== generation) return;
      state = setData(state, buildData([], [], 2, `can't list managers: ${(err as Error).message}`));
      draw();
      return;
    }
    if (mine !== generation) return;
    state = setData(state, buildData(managers, [], 1));
    draw();
    const details = await readDetails(managers);
    if (mine !== generation) return;
    state = setData(state, buildData(managers, details, 2));
    draw();
  };

  const runEffect = async (effect: Effect) => {
    if (effect.type === "quit") return quit();
    if (effect.type === "yank") {
      if (!(await pbcopy(effect.text))) {
        state = notify(state, "yank failed: pbcopy didn't take it", true);
        draw();
      }
      return;
    }
    let last = "";
    for (const args of effect.steps) {
      const result = await runVerb(args);
      last = result.last;
      if (!result.ok) {
        state = notify(setBusy(state, ""), `${effect.label} failed${result.log ? ` (${result.log})` : ""}: ${last || "see botco " + args[0]}`, true);
        draw();
        return;
      }
    }
    if (effect.after === "quit") return quit();
    state = notify(setBusy(state, ""), last);
    draw();
    await load();
  };

  let timer: NodeJS.Timeout | undefined;
  const handle = (keys: string[]) => {
    clearTimeout(timer);
    const effects: Effect[] = [];
    for (const key of keys) {
      const result = reduce(state, key);
      state = result.state;
      effects.push(...result.effects);
    }
    draw();
    for (const effect of effects) void runEffect(effect);
    if (wantsTimeout(state)) timer = setTimeout(() => handle(["timeout"]), 1000);
  };

  let partial = "";
  let escTimer: NodeJS.Timeout | undefined;
  process.stdin.setEncoding("utf8");
  process.stdin.setRawMode(true);
  process.stdin.on("data", (chunk: string) => {
    clearTimeout(escTimer);
    const { keys, rest } = parseKeys(partial + chunk);
    partial = rest;
    if (keys.length) handle(keys);
    // a lone ESC is the esc key unless the rest of a sequence follows at once
    if (partial) {
      escTimer = setTimeout(() => {
        const wasEsc = partial === "\x1b";
        partial = "";
        if (wasEsc) handle(["esc"]);
      }, 50);
    }
  });
  process.stdin.on("end", () => quit());
  process.stdin.on("close", () => quit());
  process.stdin.resume();

  process.stdout.on("resize", () => {
    state = setSize(state, process.stdout.columns || 80, process.stdout.rows || 24);
    draw(true);
  });

  writeSync(1, enterScreen);
  draw(true);
  void load();
}

if (import.meta.main) {
  if (process.argv[2] === "--json") void printJson();
  else main();
}
