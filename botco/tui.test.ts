// Tests for botco/tui.ts: the parsers and the reducer, which is pure, so key sequences are
// driven straight into it. Nothing here runs a botco verb or touches herdr; run `node --test botco/tui.test.ts`.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildData,
  charWidth,
  current,
  frame,
  initial,
  type Effect,
  type Manager,
  type Notes,
  type State,
  modelJson,
  notify,
  parseKeys,
  parseManagers,
  parseNotes,
  reduce,
  sessionAsks,
  setBusy,
  setData,
  setSize,
  textWidth,
  waitingOnYou,
  wantsTimeout,
} from "./tui.ts";

// --- parsers ---------------------------------------------------------------------------------

describe("waitingOnYou", () => {
  test("none: no header, or a header with nothing under it", () => {
    assert.deepStrictEqual(waitingOnYou("All done. Committed locally."), []);
    assert.deepStrictEqual(waitingOnYou("Done.\n\nWaiting on you:\n"), []);
    assert.deepStrictEqual(waitingOnYou("Waiting on you: nothing."), []);
    assert.deepStrictEqual(waitingOnYou(""), []);
  });

  test("a sentence that merely mentions waiting on you is not the header", () => {
    assert.deepStrictEqual(waitingOnYou("I am waiting on you for the OK, so I stopped."), []);
    assert.deepStrictEqual(waitingOnYou("Waiting on you for the OK."), []);
  });

  test("one list: each top-level bullet is an ask", () => {
    const reply = "Pushed.\n\nWaiting on you:\n- Merge the PR?\n- Which name: a or b?";
    assert.deepStrictEqual(waitingOnYou(reply), ["Merge the PR?", "Which name: a or b?"]);
  });

  test("header styles: bold, heading, colon inside the bold, numbered and starred bullets", () => {
    assert.deepStrictEqual(waitingOnYou("**Waiting on you**\n- one"), ["one"]);
    assert.deepStrictEqual(waitingOnYou("**Waiting on you:**\n- one"), ["one"]);
    assert.deepStrictEqual(waitingOnYou("## Waiting on you\n1. one\n2) two\n* three"), ["one", "two", "three"]);
  });

  test("text on the header line is an ask, and bullets after it are asks too", () => {
    assert.deepStrictEqual(waitingOnYou("Waiting on you: what the project is for."), ["what the project is for."]);
    assert.deepStrictEqual(waitingOnYou("Waiting on you: pick one:\n- A\n- B"), ["pick one:", "A", "B"]);
  });

  test("multiple lists: only the last one counts", () => {
    const reply = "Waiting on you:\n- old question\n\nThen later\n\nWaiting on you:\n- new question";
    assert.deepStrictEqual(waitingOnYou(reply), ["new question"]);
  });

  test("nested bullets and wrapped lines fold into their ask", () => {
    const reply = [
      "Waiting on you:",
      "- Pick a deploy path:",
      "  - A: staging first",
      "  - B: straight to prod",
      "- Approve the draft, which is long",
      "  and wraps onto a second line",
    ].join("\n");
    assert.deepStrictEqual(waitingOnYou(reply), ["Pick a deploy path: A: staging first B: straight to prod", "Approve the draft, which is long and wraps onto a second line"]);
  });

  test("blank lines between bullets are fine; a plain paragraph ends the list", () => {
    const reply = "Waiting on you:\n- one\n\n- two\n\nThat is all from me.\n- not an ask";
    assert.deepStrictEqual(waitingOnYou(reply), ["one", "two"]);
  });

  test("a list indented under its header still counts, and markup and control characters are stripped", () => {
    assert.deepStrictEqual(waitingOnYou("Waiting on you:\n  - **Bold** ask\n  - second \x1b[31mred\x07"), ["Bold ask", "second [31mred"]);
  });
});

describe("parseNotes", () => {
  const notes = [
    "# Notes",
    "## Where it lives",
    "- not a section we read",
    "## Working on",
    "- Building the thing",
    "  - nested detail, skipped",
    "- Second job",
    "",
    "## Decided",
    "- skipped",
    "## Open (refreshed 2026-12-16)",
    "- Check the PR tomorrow",
    "## Waiting on whom",
    "- Jeremy: OK to push",
    "- **Jeremy** to review #7",
    "- 2026-12-16 12:28: deployed on Jeremy's ask; waiting on Seb",
    "- CI on #1; Seb for the rollout",
    "- Nothing else.",
  ].join("\n");

  test("groups lines by section and by who they wait on", () => {
    assert.deepStrictEqual(parseNotes(notes), {
      working: ["Building the thing", "Second job"],
      open: ["Check the PR tomorrow"],
      needs: ["Jeremy: OK to push", "Jeremy to review #7"],
      blocked: ["2026-12-16 12:28: deployed on Jeremy's ask; waiting on Seb", "CI on #1; Seb for the rollout"],
    });
  });

  test("missing sections, empty and malformed files give empty groups", () => {
    const empty: Notes = { needs: [], blocked: [], working: [], open: [] };
    assert.deepStrictEqual(parseNotes(""), empty);
    assert.deepStrictEqual(parseNotes("just text\n- a bullet"), empty);
    assert.deepStrictEqual(parseNotes("## Open\n"), empty);
    assert.deepStrictEqual(parseNotes("## Working on\n- only this").working, ["only this"]);
  });

  test("an empty Waiting on whom ('Nothing.') adds nothing, and fenced lines are not items", () => {
    assert.deepStrictEqual(parseNotes("## Waiting on whom\n\n- Nothing.\n"), { needs: [], blocked: [], working: [], open: [] });
    assert.deepStrictEqual(parseNotes("## Open\n```\n- inside a fence\n```\n- real").open, ["real"]);
  });

  test("plain lines count as items too, and ### sub-headings do not", () => {
    assert.deepStrictEqual(parseNotes("## Open\nA plain line\n### Sub\n- bullet").open, ["A plain line", "bullet"]);
  });
});

describe("parseManagers", () => {
  const tsv = [
    // name, session, cwd, at, notes, tab, pane, status, needs
    ["a · idle-one", "/s/1", "/tmp", "2026-12-16 10:00", "/n/1", "tab-1", "p1", "idle", ""].join("\t"),
    ["b · closed-one", "/s/2", "/tmp", "2026-12-16 09:00", "/n/2", "", "", "closed", ""].join("\t"),
    ["c · asking", "/s/3", "/tmp", "2026-12-16 08:00", "/n/3", "tab-3", "p3", "idle", "needs you"].join("\t"),
    ["d · stuck", "/s/4", "/tmp", "2026-12-16 07:00", "/n/4", "tab-4", "p4", "blocked", ""].join("\t"),
    ["e · busy", "/s/5", "/tmp", "2026-12-16 06:00", "/n/5", "tab-5", "p5", "working", ""].join("\t"),
    ["f · finished", "/s/6", "/tmp", "2026-12-16 05:00", "/n/6", "tab-6", "p6", "done", ""].join("\t"),
    ["g · odd", "/s/7", "/tmp", "2026-12-16 04:00", "/n/7", "tab-7", "p7", "weird", ""].join("\t"),
    "not a manager line",
    "",
  ].join("\n");

  test("state from herdr's status and the needs token, sorted needs you, blocked, working, idle, done, closed", () => {
    const managers = parseManagers(tsv);
    assert.deepStrictEqual(managers.map(m => [m.name, m.state]), [
      ["c · asking", "needs you"],
      ["d · stuck", "blocked"],
      ["e · busy", "working"],
      ["a · idle-one", "idle"],
      ["f · finished", "done"],
      ["b · closed-one", "closed"],
      ["g · odd", "unknown"],
    ]);
    assert.partialDeepStrictEqual(managers[0], { org: "c", swimlane: "asking", file: "/s/3", notes: "/n/3", tab: "tab-3" });
  });

  test("with herdr unreachable every manager is unknown, and the order is botco's", () => {
    const down = ["a · one", "/s/1", "/tmp", "t", "/n/1", "", "", "unknown", ""].join("\t") + "\n" + ["b · two", "/s/2", "/tmp", "t", "/n/2", "", "", "unknown", ""].join("\t");
    assert.deepStrictEqual(parseManagers(down).map(m => [m.name, m.state]), [
      ["a · one", "unknown"],
      ["b · two", "unknown"],
    ]);
  });
});

describe("sessionAsks", () => {
  const line = (role: string, text: string) => JSON.stringify({ type: "message", message: { role, content: [{ type: "text", text }] } });
  const tool = (size: number) => JSON.stringify({ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(size) }] } });
  const write = (...lines: string[]) => {
    const file = join(mkdtempSync(join(tmpdir(), "botco-tui-test-")), "s.jsonl");
    writeFileSync(file, lines.join("\n") + "\n");
    return file;
  };

  test("reads the last reply's list even under megabytes of tool output", async () => {
    const file = write(line("assistant", "Waiting on you:\n- old"), tool(600_000), line("assistant", "Done.\n\nWaiting on you:\n- new ask"), tool(900_000));
    assert.deepStrictEqual(await sessionAsks(file), ["new ask"]);
  });

  test("a user message after the reply means it is answered", async () => {
    assert.deepStrictEqual(await sessionAsks(write(line("assistant", "Waiting on you:\n- q"), line("user", "yes"))), []);
  });

  test("missing, empty and malformed files give no asks", async () => {
    assert.deepStrictEqual(await sessionAsks("/nonexistent/session.jsonl"), []);
    assert.deepStrictEqual(await sessionAsks(write()), []);
    assert.deepStrictEqual(await sessionAsks(write("{not json", '{"role":"assistant"', "[]")), []);
  });

  test("text blocks only: thinking and tool calls are not asks", async () => {
    const message = { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "Waiting on you:\n- hidden" }, { type: "text", text: "Waiting on you:\n- shown" }, { type: "toolCall", name: "x" }] } };
    assert.deepStrictEqual(await sessionAsks(write(JSON.stringify(message))), ["shown"]);
  });
});

describe("parseKeys", () => {
  test("plain characters, enter, backspace, tab, ctrl keys", () => {
    assert.deepStrictEqual(parseKeys("jk:Gé").keys, ["j", "k", ":", "G", "é"]);
    assert.deepStrictEqual(parseKeys("\r\n\x7f\x08\t").keys, ["enter", "enter", "backspace", "backspace", "tab"]);
    assert.deepStrictEqual(parseKeys("\x03\x04\x15\x17").keys, ["ctrl-c", "ctrl-d", "ctrl-u", "ctrl-w"]);
  });

  test("arrows in both forms, home/end/page keys, delete", () => {
    assert.deepStrictEqual(parseKeys("\x1b[A\x1b[B\x1b[C\x1b[D").keys, ["up", "down", "right", "left"]);
    assert.deepStrictEqual(parseKeys("\x1bOA\x1bOB").keys, ["up", "down"]);
    assert.deepStrictEqual(parseKeys("\x1b[H\x1b[F\x1b[5~\x1b[6~\x1b[3~\x1b[1~\x1b[4~").keys, ["home", "end", "pageup", "pagedown", "delete", "home", "end"]);
  });

  test("a lone ESC is kept as rest; ESC then an arrow is an arrow, not esc then [A", () => {
    assert.deepStrictEqual(parseKeys("\x1b"), { keys: [], rest: "\x1b" });
    assert.deepStrictEqual(parseKeys("j\x1b"), { keys: ["j"], rest: "\x1b" });
    assert.deepStrictEqual(parseKeys("\x1b[A").keys, ["up"]);
    assert.deepStrictEqual(parseKeys("\x1b\x1b[A").keys, ["esc", "up"]);
  });

  test("a sequence split across reads waits for the rest", () => {
    const first = parseKeys("j\x1b[");
    assert.deepStrictEqual(first, { keys: ["j"], rest: "\x1b[" });
    assert.deepStrictEqual(parseKeys(first.rest + "B").keys, ["down"]);
    assert.strictEqual(parseKeys("\x1b[1;5").rest, "\x1b[1;5");
  });

  test("sequences we don't use are dropped whole, never typed", () => {
    assert.deepStrictEqual(parseKeys("\x1b[1;5C").keys, []);
    assert.deepStrictEqual(parseKeys("\x1b[200~\x1b[201~").keys, []);
    assert.deepStrictEqual(parseKeys("\x1bj").keys, []); // alt+j
    assert.deepStrictEqual(parseKeys("a\x1b[1;5Cb").keys, ["a", "b"]);
  });
});

// --- reducer ---------------------------------------------------------------------------------

const named = new Set(["esc", "enter", "backspace", "tab", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "delete", "ctrl-c", "ctrl-d", "ctrl-u", "ctrl-w", "timeout"]);

// Presses keys: a named key ("esc", "enter", "ctrl-d") or a string of plain characters ("5j").
function press(state: State, ...inputs: string[]): { state: State; effects: Effect[] } {
  const effects: Effect[] = [];
  for (const input of inputs) {
    for (const key of named.has(input) ? [input] : [...input]) {
      const r = reduce(state, key);
      state = r.state;
      effects.push(...r.effects);
    }
  }
  return { state, effects };
}

function manager(name: string, state: string, tab = ""): Manager {
  const at = name.lastIndexOf(" · ");
  return { name, org: name.slice(0, at), swimlane: name.slice(at + 3), file: `/s/${name}`, notes: `/n/${name}`, tab, at: "2026-12-16 10:00", state };
}

const none: Notes = { needs: [], blocked: [], working: [], open: [] };

// Four managers (needs you, working, idle, closed), three asks, and a board with each group.
function fixture(height = 24): State {
  const managers = [manager("acme · api", "needs you", "api"), manager("acme · web", "working", "web"), manager("beta · ops", "idle", "ops"), manager("beta · old", "closed")];
  const details = [
    { asks: ["pick A or B", "approve the plan"], notes: { ...none, needs: ["Jeremy: OK to push"], working: ["building api"] } },
    { asks: ["deploy it?"], notes: { ...none, blocked: ["CI on #5"], open: ["check tomorrow"] } },
    { asks: [], notes: { ...none, working: ["ops work"] } },
    { asks: [], notes: none },
  ];
  return setData(initial(80, height), buildData(managers, details, 2));
}

function manyRows(n: number, height = 12): State {
  const managers = [manager("org · lane", "idle")];
  const asks = Array.from({ length: n }, (_, i) => `ask ${i + 1}`);
  return setData(initial(80, height), buildData(managers, [{ asks, notes: none }], 2));
}

const at = (s: State) => s.cursor[s.view];

describe("movement", () => {
  test("j/k and arrows, clamped at both ends", () => {
    let { state } = press(fixture(), "j");
    assert.strictEqual(at(state), 1);
    state = press(state, "down", "down", "down").state;
    assert.strictEqual(at(state), 2);
    state = press(state, "k", "up").state;
    assert.strictEqual(at(state), 0);
    assert.strictEqual(at(press(state, "k", "up").state), 0);
  });

  test("counts: 5j, 3k, and a count is spent after one use", () => {
    let { state } = press(manyRows(20), "5j");
    assert.strictEqual(at(state), 5);
    state = press(state, "3k").state;
    assert.strictEqual(at(state), 2);
    state = press(state, "j").state;
    assert.strictEqual(at(state), 3);
    assert.strictEqual(state.count, "");
    assert.strictEqual(at(press(manyRows(20), "99j").state), 19);
  });

  test("gg, G, and counts for them: 10G and 3gg go to that row", () => {
    const s = manyRows(30);
    assert.strictEqual(at(press(s, "G").state), 29);
    assert.strictEqual(at(press(s, "G", "gg").state), 0);
    assert.strictEqual(at(press(s, "10G").state), 9);
    assert.strictEqual(at(press(s, "12gg").state), 11);
    assert.strictEqual(at(press(s, "100G").state), 29);
  });

  test("a leading 0 is not a count; counts cap at four digits", () => {
    assert.strictEqual(at(press(manyRows(20), "0", "j").state), 1);
    assert.strictEqual(press(manyRows(20), "123456").state.count, "1234");
  });

  test("ctrl-d and ctrl-u move half a page; pagedown a whole one", () => {
    const s = manyRows(40, 12); // 10 list lines
    let state = press(s, "ctrl-d").state;
    assert.strictEqual(at(state), 5);
    state = press(state, "ctrl-d", "ctrl-u").state;
    assert.strictEqual(at(state), 5);
    assert.strictEqual(at(press(s, "pagedown").state), 10);
    assert.strictEqual(at(press(s, "G", "pageup").state), 29);
  });

  test("the window follows the cursor", () => {
    const s = manyRows(40, 12);
    assert.strictEqual(press(s, "G").state.top.inbox, 30);
    assert.strictEqual(press(s, "9j").state.top.inbox, 0);
    assert.strictEqual(press(s, "10j").state.top.inbox, 1);
    assert.strictEqual(press(s, "G", "gg").state.top.inbox, 0);
  });

  test("moving in an empty view does nothing and doesn't crash", () => {
    const s = initial(80, 24);
    assert.strictEqual(at(press(s, "j", "G", "5j", "ctrl-d").state), 0);
    assert.deepStrictEqual(press(s, "enter", "y", "l").effects, []);
  });
});

describe("views", () => {
  test("gt and gT cycle round; counts pick or step", () => {
    const s = fixture();
    assert.strictEqual(s.view, "inbox");
    assert.strictEqual(press(s, "gt").state.view, "managers");
    assert.strictEqual(press(s, "gt", "gt").state.view, "board");
    assert.strictEqual(press(s, "gt", "gt", "gt").state.view, "inbox");
    assert.strictEqual(press(s, "gT").state.view, "board");
    assert.strictEqual(press(s, "2gt").state.view, "managers");
    assert.strictEqual(press(s, "3gt").state.view, "board");
    assert.strictEqual(press(s, "4gt").state.view, "inbox"); // there is no 4th
    assert.strictEqual(press(s, "2gT").state.view, "managers");
    assert.strictEqual(press(s, "4gT").state.view, "board");
  });

  test("1, 2, 3 are views once nothing follows them", () => {
    const s = fixture();
    let state = press(s, "3").state;
    assert.strictEqual(state.view, "inbox");
    assert.strictEqual(wantsTimeout(state), true);
    state = press(state, "timeout").state;
    assert.strictEqual(state.view, "board");
    assert.strictEqual(state.count, "");
    assert.strictEqual(wantsTimeout(state), false);
    assert.strictEqual(press(s, "2", "timeout").state.view, "managers");
    assert.strictEqual(press(press(s, "3", "timeout").state, "1", "timeout").state.view, "inbox");
  });

  test("1, 2, 3 that start a count do not switch views: 10G, 3k, 2gt", () => {
    const s = press(fixture(), "gt").state; // Managers
    const r = manyRows(30);
    const state = press({ ...r, view: "managers" as const }, "10G").state;
    assert.strictEqual(state.view, "managers");
    assert.strictEqual(at(state), 0); // only one manager in that fixture: clamped, no view change
    assert.strictEqual(press(manyRows(30), "10G").state.view, "inbox");
    assert.strictEqual(at(press(manyRows(30), "10G").state), 9);
    assert.strictEqual(press(s, "2", "k").state.view, "managers");
    assert.strictEqual(press(fixture(), "2gt").state.view, "managers");
    assert.strictEqual(press(fixture(), "1", "timeout", "1", "0", "timeout").state.view, "inbox");
  });

  test("a count that is not 1-3 alone never asks for a timeout; esc drops a pending digit", () => {
    assert.strictEqual(wantsTimeout(press(fixture(), "5").state), false);
    assert.strictEqual(wantsTimeout(press(fixture(), "12").state), false);
    const state = press(fixture(), "2", "esc", "timeout").state;
    assert.strictEqual(state.view, "inbox");
  });

  test("each view keeps its own cursor", () => {
    let state = press(fixture(), "j").state;
    state = press(state, "gt", "2j", "gt").state;
    assert.strictEqual(state.view, "board");
    state = press(state, "gt", "gt").state;
    assert.strictEqual(state.view, "managers");
    assert.strictEqual(at(state), 2);
    assert.strictEqual(state.cursor.inbox, 1);
  });

  test("the board's cursor skips header rows", () => {
    let state = press(fixture(), "3gt").state;
    assert.strictEqual(state.view, "board");
    const rows = [] as string[];
    for (let i = 0; i < 8; i++) {
      rows.push(current(state)!.text);
      state = press(state, "j").state;
    }
    assert.deepStrictEqual(rows, ["Jeremy: OK to push", "CI on #5", "building api", "ops work", "check tomorrow", "check tomorrow", "check tomorrow", "check tomorrow"]);
    assert.strictEqual(current(press(state, "gg").state)!.text, "Jeremy: OK to push");
    assert.strictEqual(current(press(state, "G").state)!.text, "check tomorrow");
  });

  test("h goes back to the view you came from", () => {
    const state = press(fixture(), "gt", "gt", "h").state;
    assert.strictEqual(state.view, "managers");
  });
});

describe("pending keys", () => {
  test("esc cancels a count, and the next key is not counted", () => {
    const state = press(manyRows(20), "5", "esc", "j").state;
    assert.strictEqual(at(state), 1);
  });

  test("esc cancels d, so a following d is a fresh operator, not dd", () => {
    const s = press(fixture(), "gt").state;
    const r = press(s, "d", "esc", "d");
    assert.strictEqual(r.state.op, "d");
    assert.strictEqual(r.state.mode, "normal");
    assert.deepStrictEqual(r.effects, []);
    assert.strictEqual(press(s, "d", "esc", "d", "esc").state.op, "");
  });

  test("esc cancels g, so gt after it is not a view switch", () => {
    const state = press(fixture(), "g", "esc", "t").state;
    assert.strictEqual(state.view, "inbox");
    assert.strictEqual(state.op, "");
  });

  test("a key that completes nothing cancels the operator and is not run", () => {
    assert.strictEqual(at(press(manyRows(20), "d", "j").state), 0);
    assert.strictEqual(at(press(manyRows(20), "g", "j").state), 0);
    const r = press(press(fixture(), "gt").state, "d", "q");
    assert.deepStrictEqual(r.effects, []);
    assert.strictEqual(r.state.op, "");
  });

  test("unknown keys do nothing, and drop a pending count", () => {
    const s = fixture();
    assert.deepStrictEqual(press(s, "z").state, s);
    assert.deepStrictEqual(press(s, "Z", "w", "tab", "left", "delete").effects, []);
    assert.strictEqual(at(press(manyRows(20), "5", "z", "j").state), 1);
  });

  test("esc with nothing pending turns the search highlight off but keeps the pattern for n and N, then does nothing", () => {
    let state = press(fixture(), "/", "acme", "enter").state;
    assert.strictEqual(state.marked, true);
    state = press(state, "esc").state;
    assert.strictEqual(state.search, "acme");
    assert.strictEqual(state.marked, false);
    assert.deepStrictEqual(press(state, "esc").state, state);
    state = press(state, "n").state;
    assert.strictEqual(at(state), 1); // n still finds the next match ...
    assert.strictEqual(state.marked, true); // ... and lights them again
    assert.strictEqual(at(press(press(state, "h").state, "N").state), 0);
  });
});

describe("quit", () => {
  test("q and ctrl-c quit, ctrl-c even with something pending", () => {
    assert.deepStrictEqual(press(fixture(), "q").effects, [{ type: "quit" }]);
    assert.deepStrictEqual(press(fixture(), "ctrl-c").effects, [{ type: "quit" }]);
    assert.deepStrictEqual(press(fixture(), "5", "d", "ctrl-c").effects, [{ type: "quit" }]);
  });
});

describe("search", () => {
  const s = () => press(fixture(), "gt", "gt").state; // board: Jeremy, CI, building, ops, check

  test("incremental: the cursor follows the pattern as it is typed, from where the search began", () => {
    let state = press(s(), "/").state;
    assert.strictEqual(state.mode, "search");
    state = press(state, "c", "i").state;
    assert.strictEqual(current(state)!.text, "CI on #5");
    state = press(state, "backspace", "h", "e").state; // "che": rows are matched on their org · swimlane too, so "c" alone would stop on acme
    assert.strictEqual(current(state)!.text, "check tomorrow");
    state = press(state, "backspace", "backspace", "backspace").state;
    assert.strictEqual(at(state), 0); // empty pattern: back where it began
    assert.strictEqual(state.mode, "search");
  });

  test("enter accepts and stays on the match; esc cancels and goes back", () => {
    let state = press(s(), "/", "ops", "enter").state;
    assert.strictEqual(state.mode, "normal");
    assert.strictEqual(current(state)!.text, "ops work");
    assert.strictEqual(state.search, "ops");
    state = press(s(), "j", "/", "check", "esc").state;
    assert.strictEqual(state.mode, "normal");
    assert.strictEqual(at(state), 1);
    assert.strictEqual(state.search, "");
  });

  test("backspace on an empty search line cancels it", () => {
    const state = press(s(), "j", "/", "backspace").state;
    assert.strictEqual(state.mode, "normal");
    assert.strictEqual(at(state), 1);
  });

  test("n and N go to the next and previous match and wrap round; a count repeats them", () => {
    let state = press(s(), "/", "ing", "enter").state; // "building api" only on the board...
    assert.strictEqual(current(state)!.text, "building api");
    const inbox = press(fixture(), "/", "a", "enter").state; // matches in names too: acme · api
    assert.strictEqual(inbox.search, "a");
    let seq = press(fixture(), "/", "acme", "enter").state;
    const names = [] as number[];
    for (let i = 0; i < 4; i++) {
      names.push(at(seq));
      seq = press(seq, "n").state;
    }
    assert.deepStrictEqual(names, [0, 1, 2, 0]); // asks 0,1 are acme · api, 2 is acme · web, then wraps
    state = press(fixture(), "/", "acme", "enter", "N").state;
    assert.strictEqual(at(state), 2); // wrapped backwards
    assert.strictEqual(at(press(fixture(), "/", "acme", "enter", "2n").state), 2);
  });

  test("smartcase: lower-case ignores case, a capital matches exactly", () => {
    assert.strictEqual(current(press(s(), "/", "jeremy", "enter").state)!.text, "Jeremy: OK to push");
    const state = press(s(), "j", "/", "Jeremy", "enter").state;
    assert.strictEqual(current(state)!.text, "Jeremy: OK to push"); // wrapped round to it
    const miss = press(s(), "/", "CI", "enter").state;
    assert.strictEqual(current(miss)!.text, "CI on #5");
    const none = press(s(), "/", "ci x", "enter").state;
    assert.ok(none.message.includes("not found"));
    assert.strictEqual(none.error, true);
    assert.strictEqual(at(none), 0);
  });

  test("enter on an empty line repeats the last search; n with no search says so", () => {
    let state = press(fixture(), "/", "acme", "enter").state;
    assert.strictEqual(at(state), 0);
    state = press(state, "/", "enter").state;
    assert.strictEqual(at(state), 1);
    assert.strictEqual(press(fixture(), "n").state.message, "no previous search");
  });

  test("ctrl-u and ctrl-w edit the line; keys that are not text are ignored", () => {
    let state = press(fixture(), "/", "foo bar", "ctrl-w").state;
    assert.strictEqual(state.input, "foo ");
    state = press(state, "ctrl-u", "up", "left").state;
    assert.strictEqual(state.input, "");
    assert.strictEqual(state.mode, "search");
  });

  test("searching works in every view, and on a manager's tab and state too", () => {
    const state = press(fixture(), "gt", "/", "closed", "enter").state;
    assert.strictEqual(current(state)!.name, "beta · old");
    assert.strictEqual(current(press(fixture(), "gt", "/", "ops", "enter").state)!.name, "beta · ops"); // its tab
  });
});

describe("command line", () => {
  test(": opens it; esc cancels; backspace on an empty one closes it", () => {
    let state = press(fixture(), ":").state;
    assert.strictEqual(state.mode, "command");
    assert.strictEqual(press(state, "esc").state.mode, "normal");
    state = press(state, "ab", "backspace", "backspace").state;
    assert.strictEqual(state.mode, "command");
    assert.strictEqual(state.input, "");
    assert.strictEqual(press(state, "backspace").state.mode, "normal");
  });

  test(":<number> goes to that row (1-based), clamped", () => {
    assert.strictEqual(at(press(manyRows(20), ":", "7", "enter").state), 6);
    assert.strictEqual(at(press(manyRows(20), ":", "500", "enter").state), 19);
    assert.strictEqual(at(press(manyRows(20), "5j", ":", "1", "enter").state), 0);
    assert.strictEqual(at(press(manyRows(20), ":", "0", "enter").state), 0);
  });

  test(":q, :quit and :q! quit", () => {
    for (const word of ["q", "quit", "q!"]) assert.deepStrictEqual(press(fixture(), ":", word, "enter").effects, [{ type: "quit" }]);
  });

  test("an unknown command says so and does nothing", () => {
    const r = press(fixture(), ":", "frobnicate", "enter");
    assert.deepStrictEqual(r.effects, []);
    assert.strictEqual(r.state.message, "not a command: frobnicate");
    assert.strictEqual(r.state.mode, "normal");
  });

  test(":open, :restart and :archive act on the selected row's manager in any view", () => {
    const open = press(fixture(), "j", ":", "open", "enter").effects;
    assert.deepStrictEqual(open, [{ type: "run", label: "opening acme · api", steps: [["go", "acme · api"]], after: "quit" }]);
    const restart = press(fixture(), "gt", "j", ":", "restart", "enter").effects;
    assert.deepStrictEqual(restart, [{ type: "run", label: "restarting acme · web", steps: [["restart", "acme · web"]], after: "refresh" }]);
    const archive = press(fixture(), "gt", ":", "archive", "enter");
    assert.deepStrictEqual(archive.effects, []); // asks first
    assert.strictEqual(archive.state.mode, "confirm");
    assert.deepStrictEqual(press(archive.state, "y").effects, [{ type: "run", label: "archiving acme · api", steps: [["archive", "acme · api"]], after: "refresh" }]);
  });

  test(":hire <org> <swimlane> hires, then goes to the new tab; other argument counts are refused", () => {
    assert.deepStrictEqual(press(fixture(), ":", "hire new-org lane-1", "enter").effects, [
      { type: "run", label: "hiring new-org · lane-1", steps: [["hire", "new-org", "lane-1"], ["go", "new-org · lane-1"]], after: "quit" },
    ]);
    for (const line of ["hire", "hire only-org", "hire a b c"]) {
      const r = press(fixture(), ":", line, "enter");
      assert.deepStrictEqual(r.effects, []);
      assert.strictEqual(r.state.message, "usage: :hire <org> <swimlane>");
    }
  });

  test("o opens the line ready for :hire's arguments, in every view", () => {
    for (const keys of ["", "gt", "gtgt"]) {
      const state = press(fixture(), keys, "o").state;
      assert.strictEqual(state.mode, "command");
      assert.strictEqual(state.input, "hire ");
    }
    assert.partialDeepStrictEqual(press(fixture(), "o", "my-org my-lane", "enter").effects[0], { type: "run", steps: [["hire", "my-org", "my-lane"], ["go", "my-org · my-lane"]] });
  });

  test("a command with nothing selected says so", () => {
    assert.strictEqual(press(initial(), ":", "open", "enter").state.message, "nothing selected");
  });
});

describe("what keys emit, per view", () => {
  test("enter, l and right go to that row's manager in all three views", () => {
    const go = (name: string): Effect[] => [{ type: "run", label: `opening ${name}`, steps: [["go", name]], after: "quit" }];
    for (const key of ["enter", "l", "right"]) {
      assert.deepStrictEqual(press(fixture(), "j", key).effects, go("acme · api")); // inbox row 2 is acme · api's second ask
      assert.deepStrictEqual(press(fixture(), "gt", "2j", key).effects, go("beta · ops"));
      assert.deepStrictEqual(press(fixture(), "gtgt", "j", key).effects, go("acme · web")); // board: CI on #5
    }
    assert.deepStrictEqual(press(fixture(), "2j", "enter").effects, go("acme · web"));
  });

  test("y yanks the ask in the inbox, the name in managers, the note on the board", () => {
    const r = press(fixture(), "j", "y");
    assert.deepStrictEqual(r.effects, [{ type: "yank", text: "approve the plan" }]);
    assert.strictEqual(r.state.message, "yanked: approve the plan");
    assert.deepStrictEqual(press(fixture(), "gt", "y").effects, [{ type: "yank", text: "acme · api" }]);
    assert.deepStrictEqual(press(fixture(), "gtgt", "y").effects, [{ type: "yank", text: "Jeremy: OK to push" }]);
  });

  test("r restarts in Managers only; dd archives (after y/n) in Managers only", () => {
    assert.deepStrictEqual(press(fixture(), "gt", "j", "r").effects, [{ type: "run", label: "restarting acme · web", steps: [["restart", "acme · web"]], after: "refresh" }]);
    for (const keys of ["", "gtgt"]) {
      assert.deepStrictEqual(press(fixture(), keys, "r").effects, []);
      assert.deepStrictEqual(press(fixture(), keys, "dd").effects, []);
      assert.strictEqual(press(fixture(), keys, "dd").state.mode, "normal");
    }
    assert.ok(press(fixture(), "r").state.message.includes("Managers view"));
  });

  test("dd asks first; only y archives; anything else, esc included, cancels", () => {
    const asked = press(fixture(), "gt", "2j", "dd");
    assert.deepStrictEqual(asked.effects, []);
    assert.strictEqual(asked.state.mode, "confirm");
    assert.strictEqual(asked.state.confirm!.text, "Archive beta · ops? [y/N]");
    assert.deepStrictEqual(press(asked.state, "y").effects, [{ type: "run", label: "archiving beta · ops", steps: [["archive", "beta · ops"]], after: "refresh" }]);
    assert.strictEqual(press(asked.state, "Y").effects.length, 1);
    for (const key of ["n", "N", "esc", "enter", "j", "q"]) {
      const r = press(asked.state, key);
      assert.deepStrictEqual(r.effects, []);
      assert.strictEqual(r.state.mode, "normal");
      assert.strictEqual(r.state.message, "nothing archived");
    }
  });

  test("archiving an org's last manager says the org goes too; a closed sibling still counts as a manager", () => {
    const load = (managers: Manager[]) => setData(initial(80, 24), buildData(managers, managers.map(() => ({ asks: [], notes: none })), 2));
    const last = "Archive solo · lead? It's solo's last manager: the org moves to history. [y/N]";
    const alone = load([manager("acme · api", "working"), manager("acme · web", "idle"), manager("solo · lead", "idle")]);
    const asked = press(alone, "gt", "2j", "dd");
    assert.strictEqual(asked.state.confirm!.text, last);
    assert.deepStrictEqual(press(asked.state, "y").effects, [{ type: "run", label: "archiving solo · lead", steps: [["archive", "solo · lead"]], after: "refresh" }]);
    assert.strictEqual(press(alone, "gt", "2j", ":", "archive", "enter").state.confirm!.text, last);
    assert.strictEqual(press(alone, "gt", "dd").state.confirm!.text, "Archive acme · api? [y/N]");
    const sibling = load([manager("solo · lead", "idle"), manager("solo · old", "closed")]);
    assert.strictEqual(press(sibling, "gt", "dd").state.confirm!.text, "Archive solo · lead? [y/N]");
  });

  test("a verb is not started while another is running", () => {
    const busy = setBusy(fixture(), "restarting acme · web");
    const r = press(busy, "enter");
    assert.deepStrictEqual(r.effects, []);
    assert.strictEqual(r.state.message, "restarting acme · web: wait for it to finish");
    assert.strictEqual(r.state.error, true);
    assert.deepStrictEqual(press(setBusy(press(fixture(), "gt").state, "x"), "dd", "y").effects, []);
    assert.deepStrictEqual(press(busy, "j", "q").effects, [{ type: "quit" }]); // moving and quitting still work
  });

  test("a verb is marked running by the key that starts it, so two keys in one read start it once", () => {
    const managers = press(fixture(), "gt").state;
    const first = press(managers, "r");
    assert.strictEqual(first.effects.length, 1);
    assert.strictEqual(first.state.busy, "restarting acme · api");
    const twice = press(managers, "r", "r");
    assert.strictEqual(twice.effects.length, 1);
    assert.strictEqual(twice.state.message, "restarting acme · api: wait for it to finish");
    assert.strictEqual(press(managers, "enter", "enter", "l").effects.length, 1);
    assert.strictEqual(press(managers, "d", "d", "y", "r").effects.length, 1); // the archive; the r behind it is refused
    assert.strictEqual(press(managers, ":", "hire a b", "enter", "r").effects.length, 1);
    assert.strictEqual(press(setBusy(first.state, ""), "r").effects.length, 1); // the runner clears it when the verb ends
  });

  test("the message clears on the next key; a runner message shows until then", () => {
    let state = notify(fixture(), "acme · web restarted", false);
    assert.strictEqual(state.message, "acme · web restarted");
    state = press(state, "j").state;
    assert.strictEqual(state.message, "");
  });
});

describe("modelJson", () => {
  test("managers, asks and board notes in the order the TUI shows them; the error only when there is one", () => {
    const model = modelJson(fixture().data);
    assert.deepStrictEqual(model.managers[0], { name: "acme · api", org: "acme", swimlane: "api", state: "needs you", needs: true, tab: "api", notes: "/n/acme · api", session: "/s/acme · api" });
    assert.deepStrictEqual(model.managers.map(m => m.needs), [true, false, false, false]);
    assert.deepStrictEqual(model.inbox, [
      { name: "acme · api", ask: "pick A or B" },
      { name: "acme · api", ask: "approve the plan" },
      { name: "acme · web", ask: "deploy it?" },
    ]);
    assert.deepStrictEqual(model.board, [
      { group: "needs", name: "acme · api", text: "Jeremy: OK to push" },
      { group: "blocked", name: "acme · web", text: "CI on #5" },
      { group: "working", name: "acme · api", text: "building api" },
      { group: "working", name: "beta · ops", text: "ops work" },
      { group: "open", name: "acme · web", text: "check tomorrow" },
    ]);
    assert.strictEqual("error" in model, false);
    const failed = modelJson(buildData([], [], 2, "can't list managers: boom"));
    assert.deepStrictEqual(failed, { managers: [], inbox: [], board: [], error: "can't list managers: boom" });
  });
});

describe("data refresh", () => {
  test("a refresh keeps the cursor on the same manager even when the order changed", () => {
    let state = press(fixture(), "gt", "2j").state;
    assert.strictEqual(current(state)!.name, "beta · ops");
    const managers = [manager("beta · ops", "needs you"), manager("acme · api", "idle"), manager("acme · web", "working"), manager("beta · old", "closed")];
    state = setData(state, buildData(managers, managers.map(() => ({ asks: [], notes: none })), 2));
    assert.strictEqual(current(state)!.name, "beta · ops");
    assert.strictEqual(at(state), 0);
  });

  test("when the row is gone the cursor stays in range", () => {
    let state = press(fixture(), "G").state;
    state = setData(state, buildData([manager("acme · api", "idle")], [{ asks: [], notes: none }], 2));
    assert.strictEqual(at(state), 0);
    assert.strictEqual(current(state), undefined);
  });

  test("an unreadable herdr or botco error leaves empty views, not a crash", () => {
    const state = setData(initial(), buildData([], [], 2, "can't list managers: boom"));
    assert.ok(frame(state).includes("can't list managers: boom"));
    assert.strictEqual(press(state, "j", "gt", "j", "gt", "G").state.view, "board");
  });
});

// --- drawing ---------------------------------------------------------------------------------

const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

describe("frame", () => {
  test("every frame is height lines of exactly width columns, however narrow", () => {
    for (const [w, h] of [[80, 24], [40, 10], [20, 5], [8, 3], [3, 3], [1, 1]] as const) {
      for (const keys of ["", "gt", "gtgt", "G", "/ac", ":ho"]) {
        const state = press(setSize(fixture(), w, h), keys).state;
        const lines = frame(state).split("\r\n");
        assert.strictEqual(lines.length, h);
        for (const line of lines) assert.strictEqual(textWidth(plain(line)), w);
      }
    }
  });

  test("rows are cut with an ellipsis, not wrapped, and wide characters count double", () => {
    const managers = [manager("org · lane", "idle")];
    const wide = "日本語".repeat(20) + " tail";
    let state = setData(initial(30, 8), buildData(managers, [{ asks: [wide, "short ask"], notes: none }], 2));
    const lines = frame(state).split("\r\n").map(plain);
    assert.ok(lines[1].includes("…"));
    assert.strictEqual(textWidth(lines[1]), 30);
    assert.ok(lines[2].includes("short ask"));
    assert.strictEqual(charWidth("日"), 2);
    assert.strictEqual(charWidth("e"), 1);
    assert.strictEqual(charWidth("\u0301"), 0);
    state = setSize(state, 31, 8);
    for (const line of frame(state).split("\r\n")) assert.strictEqual(textWidth(plain(line)), 31);
  });

  test("control characters never reach the screen", () => {
    const state = setData(initial(60, 6), buildData([manager("org · lane", "idle")], [{ asks: [waitingOnYou("Waiting on you:\n- a\x1b[2Jb\x07c")[0]], notes: none }], 2));
    assert.ok(!frame(state).includes("\x1b[2J"));
    assert.ok(plain(frame(state)).includes("a [2Jb c"));
  });

  test("the header counts each view, and the status line shows what is pending", () => {
    const lines = (s: State) => frame(s).split("\r\n").map(plain);
    assert.ok(lines(fixture())[0].includes("Inbox 3"));
    assert.ok(lines(fixture())[0].includes("Managers 4"));
    assert.ok(lines(fixture())[0].includes("Board 5"));
    const pending = lines(press(fixture(), "5", "d").state);
    assert.ok(pending[pending.length - 1].includes("5d"));
    const searching = lines(press(fixture(), "/", "ab").state);
    assert.strictEqual(searching[searching.length - 1].startsWith("/ab"), true);
    const typing = lines(press(fixture(), ":", "hire x").state);
    assert.strictEqual(typing[typing.length - 1].startsWith(":hire x"), true);
    const asking = lines(press(fixture(), "gt", "dd").state);
    assert.ok(asking[asking.length - 1].includes("Archive acme · api? [y/N]"));
  });

  test("the board draws its four headers in order, with counts; managers show their state", () => {
    const board = frame(press(fixture(24), "gtgt").state).split("\r\n").map(plain);
    const headers = board.filter(l => /^ (Needs you|Blocked on others|Working|Open) \d/.test(l)).map(l => l.trimEnd());
    assert.deepStrictEqual(headers, [" Needs you 1", " Blocked on others 1", " Working 2", " Open 1"]);
    const managers = frame(press(fixture(24), "gt").state).split("\r\n").map(plain);
    assert.ok(managers[1].includes("needs you"));
    assert.ok(managers[1].includes("acme · api"));
    assert.ok(managers[4].includes("closed"));
  });

  test("before anything is read it says loading; an empty inbox says so", () => {
    assert.ok(plain(frame(initial(60, 6))).includes("loading…"));
    const empty = setData(initial(60, 6), buildData([manager("a · b", "idle")], [{ asks: [], notes: none }], 2));
    assert.ok(plain(frame(empty)).includes("Nothing is waiting on you."));
  });

  test("the selected row is highlighted and a search match stands out", () => {
    const state = press(fixture(), "/", "approve", "enter").state;
    const raw = frame(state).split("\r\n");
    assert.ok(raw[2].includes("48;2;61;72;77")); // selection background on the cursor row
    assert.ok(raw[2].includes("30;48;2;219;188;127")); // the match
    assert.ok(!raw[1].includes("48;2;61;72;77"));
  });

  test("matches are only lit while the search is marked", () => {
    const lit = press(fixture(), "/", "approve", "enter").state;
    assert.ok(frame(lit).includes("30;48;2;219;188;127"));
    assert.ok(!frame(press(lit, "esc").state).includes("30;48;2;219;188;127"));
  });

  test("resizing keeps the cursor on screen", () => {
    let state = press(manyRows(50, 24), "40j").state;
    state = setSize(state, 80, 6);
    const lines = frame(state).split("\r\n").map(plain);
    assert.strictEqual(lines.length, 6);
    assert.strictEqual(lines.some(l => l.includes("ask 41")), true);
  });
});
