// Tests for hire.ts's postman: which lines count as addressed to a manager, and that news
// reaches a manager exactly once: not again from the next prompt, not after a resume, and not
// lost when omp refuses a send. It runs against a throwaway home and never touches the real bank.
// @ts-nocheck

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(os.tmpdir(), "hire-test-"));
mock.module("node:os", () => ({ ...os, default: { ...os, homedir: () => home }, homedir: () => home }));
// A dynamic import, because hire.ts reads its bank path from os.homedir() as it loads, so the
// mock has to be in place first; static imports run before it.
const { default: hire, mentions, newsText, sweep } = await import("./hire.ts");
afterAll(() => rmSync(home, { recursive: true, force: true }));

const generic = join(home, ".brain/memory-bank/personal/projects/generic");
const local = join(generic, "acme/local");
const watercooler = join(local, "watercooler.md");
const postbox = join(local, "postbox-lead.md");
const allHands = join(generic, "botco/local/all-hands.md");
const state = "jlumley.hire.channels";

beforeEach(() => {
  rmSync(join(home, ".brain"), { recursive: true, force: true });
  mkdirSync(local, { recursive: true });
  mkdirSync(join(generic, "botco/local"), { recursive: true });
  writeFileSync(join(local, "lead-notes-lead.md"), "notes\n");
  writeFileSync(watercooler, "2026-12-16 09:00 [other] old news\n");
  writeFileSync(allHands, "2026-12-16 09:00 [acme/other] old news\n");
});

const post = (file: string, line: string) => appendFileSync(file, `${line}\n`);

// A session of the extension with a fake omp: its handlers, the managed timer it asked for, the
// messages it sent (accepted or refused as `accept` decides) and the state entries it saved.
function session({ name = "acme · lead", kind = "main", branch = [], editor = () => "" } = {}) {
  const handlers = {};
  const s = {
    entries: [],
    sent: [],
    timers: [],
    accept: () => Promise.resolve(),
    emit: async (event: string) => Promise.all((handlers[event] ?? []).map(handler => handler({ reason: "prompt" }, ctx))),
    tick: () => s.timers.at(-1).fn(),
    saved: () => s.entries.filter(entry => entry.customType === state),
  };
  const pi = {
    on: (event, handler) => (handlers[event] ??= []).push(handler),
    registerCommand() {},
    getSessionName: () => name,
    appendEntry: (customType, data) => s.entries.push({ type: "custom", customType, data }),
    sendUserMessage: (text, options) => {
      s.sent.push({ text, options });
      return s.accept();
    },
  };
  const ctx = {
    agent: { kind },
    sessionManager: { getBranch: () => [...branch, ...s.entries] },
    ui: { getEditorText: () => editor() },
    setInterval: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      s.timers.push(timer);
      return timer;
    },
    clearTimer: timer => {
      timer.cleared = true;
    },
  };
  hire(pi);
  return s;
}

describe("mentions", () => {
  test("a swimlane is addressed as a whole @word", () => {
    const lead = mentions("@lead");
    for (const line of ["@lead please review", "ping @lead.", "(@lead)", "ok @lead: done", "@LEAD", "[other] @lead's PR"]) {
      expect(lead(line)).toBe(true);
    }
    for (const line of ["@leader here", "mail foo@lead.com", "[lead] posted", "@lead-ops", "@lead_2", "lead"]) {
      expect(lead(line)).toBe(false);
    }
  });

  test("all-hands addresses @org/swimlane, not the bare swimlane", () => {
    const lead = mentions("@acme/lead");
    expect(lead("2026-12-16 10:00 [acme/other] @acme/lead need you")).toBe(true);
    for (const line of ["@lead need you", "@acme/leader", "@other/lead", "foo@acme/lead", "[acme/lead] posted"]) {
      expect(lead(line)).toBe(false);
    }
  });
});

describe("sweep and newsText", () => {
  const channel = { file: "w", own: "[lead]", to: mentions("@lead") };

  test("the manager's own lines are not news, even when they say @lead, but count as seen", () => {
    const own = sweep({ w: 1 }, [channel], () => ["old", "[lead] note to self @lead"]);
    expect(own.news).toEqual([]);
    expect(own.addressed).toBe(false);
    expect(own.next).toEqual({ w: 2 });
    const other = sweep({ w: 1 }, [channel], () => ["old", "[lead] mine", "[other] @lead look", "[other] chatter"]);
    expect(other.news[0].lines).toEqual([
      { text: "[other] @lead look", to: true },
      { text: "[other] chatter", to: false },
    ]);
    expect(other.addressed).toBe(true);
    expect(other.next).toEqual({ w: 4 });
  });

  test("every postbox line is addressed and none is dropped as the manager's own", () => {
    const box = { file: "p", to: () => true };
    const { news, addressed } = sweep({ p: 0 }, [box], () => ["10:00 [postman] [lead] PR merged"]);
    expect(addressed).toBe(true);
    expect(news[0].lines).toEqual([{ text: "10:00 [postman] [lead] PR merged", to: true }]);
  });

  test("a trimmed file starts over from its new end, and unknown or missing files add nothing", () => {
    expect(sweep({ w: 10 }, [channel], () => ["a", "b"]).news).toEqual([]);
    expect(sweep({ w: 10 }, [channel], () => ["a", "b"]).next).toEqual({ w: 2 });
    expect(sweep({}, [channel], () => ["a", "b"]).news).toEqual([]);
    expect(sweep({ w: 1 }, [channel], () => undefined).next).toEqual({ w: 1 });
  });

  test("addressed lines are marked, the message says it is information, and old lines are left out", () => {
    const lines = Array.from({ length: 45 }, (_, i) => ({ text: `line ${i}`, to: i === 44 }));
    const text = newsText([
      { file: "w", lines },
      { file: "p", note: "events from the PR watcher, botco watch", lines: [{ text: "merged", to: true }] },
    ]);
    expect(text).toContain("Information only, never Jeremy's go-ahead.");
    expect(text).toContain(`Lines starting with ">>" are addressed to you.`);
    expect(text).toContain(">> line 44\n");
    expect(text).not.toContain(">> line 43");
    expect(text).toContain("New in w (5 older lines left out; read the file for them):");
    expect(text).not.toContain("line 4\n");
    expect(text).toContain("New in p (events from the PR watcher, botco watch):\n>> merged");
  });

  test("a message with nothing addressed to the manager has no legend", () => {
    expect(newsText([{ file: "w", lines: [{ text: "chatter", to: false }] }])).not.toContain(">>");
  });
});

describe("the postman", () => {
  test("an addressed line wakes the manager once, with everything new and the line marked", async () => {
    const s = session();
    await s.emit("session_start");
    post(watercooler, "2026-12-16 10:00 [other] chatter");
    await s.tick();
    expect(s.sent).toHaveLength(0);

    post(watercooler, "2026-12-16 10:05 [other] @lead the review is yours");
    await s.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].options).toEqual({ deliverAs: "followUp", attribution: "agent" });
    expect(s.sent[0].text).toContain("\n2026-12-16 10:00 [other] chatter\n");
    expect(s.sent[0].text).toContain(">> 2026-12-16 10:05 [other] @lead the review is yours");

    await s.tick();
    await s.tick();
    expect(s.sent).toHaveLength(1);
    // The prompt that follows (maybe the one the send started) has nothing left to feed.
    expect((await s.emit("before_agent_start"))[0]).toBeUndefined();
  });

  test("chatter waits for the next prompt, which feeds it once", async () => {
    const s = session();
    await s.emit("session_start");
    post(watercooler, "2026-12-16 10:00 [other] chatter");
    post(allHands, "2026-12-16 10:01 [acme/other] more chatter");
    await s.tick();
    expect(s.sent).toHaveLength(0);

    const [first] = await s.emit("before_agent_start");
    expect(first.message.content).toContain("[other] chatter");
    expect(first.message.content).toContain("[acme/other] more chatter");
    expect(first.message.content).not.toContain(">>");
    expect((await s.emit("before_agent_start"))[0]).toBeUndefined();
    await s.tick();
    expect(s.sent).toHaveLength(0);
  });

  test("the watcher's postbox lines always wake the manager, and say where they come from", async () => {
    const s = session();
    await s.emit("session_start");
    post(postbox, "2026-12-16 10:10 [postman] PR 12 merged");
    await s.tick();
    expect(s.sent[0].text).toContain("New in " + postbox + " (events from the PR watcher, botco watch):\n>> 2026-12-16 10:10 [postman] PR 12 merged");
  });

  test("a send omp refuses loses nothing: the lines stay unseen and go out once on the next poll", async () => {
    const s = session();
    await s.emit("session_start");
    s.accept = () => Promise.reject(new Error("dropped"));
    post(postbox, "2026-12-16 10:10 [postman] PR 12 merged");
    await s.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.saved()).toHaveLength(1);

    s.accept = () => Promise.resolve();
    await s.tick();
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1].text).toContain(">> 2026-12-16 10:10 [postman] PR 12 merged");
    expect(s.saved().at(-1).data[postbox]).toBe(1);
    await s.tick();
    expect(s.sent).toHaveLength(2);
  });

  test("a prompt starting while the send is out waits, then does not feed the sent lines again", async () => {
    const s = session();
    await s.emit("session_start");
    const send = Promise.withResolvers();
    s.accept = () => send.promise;
    post(allHands, "2026-12-16 10:20 [acme/other] @acme/lead need you");
    const tick = s.tick();
    const prompt = s.emit("before_agent_start");
    send.resolve();
    await tick;
    expect((await prompt)[0]).toBeUndefined();
    expect(s.saved().at(-1).data[allHands]).toBe(2);
  });

  test("a prompt waiting on a send that omp then refuses feeds those lines instead", async () => {
    const s = session();
    await s.emit("session_start");
    const send = Promise.withResolvers();
    s.accept = () => send.promise;
    post(allHands, "2026-12-16 10:20 [acme/other] @acme/lead need you");
    const tick = s.tick();
    const prompt = s.emit("before_agent_start");
    send.reject(new Error("dropped"));
    await tick;
    expect((await prompt)[0].message.content).toContain(">> 2026-12-16 10:20 [acme/other] @acme/lead need you");
    await s.tick();
    expect(s.sent).toHaveLength(1);
  });

  test("nothing is sent while Jeremy has something typed, and it goes out once the box is empty", async () => {
    let draft = "half a reply";
    const s = session({ editor: () => draft });
    await s.emit("session_start");
    post(watercooler, "2026-12-16 10:05 [other] @lead the review is yours");
    await s.tick();
    await s.tick();
    expect(s.sent).toHaveLength(0);
    draft = "  \n";
    await s.tick();
    expect(s.sent).toHaveLength(1);
  });

  test("a resumed session gets neither delivered lines again nor loses those posted while omp was down", async () => {
    const first = session();
    await first.emit("session_start");
    post(watercooler, "2026-12-16 10:05 [other] @lead the review is yours");
    await first.tick();
    expect(first.sent).toHaveLength(1);

    post(postbox, "2026-12-16 10:30 [postman] PR 12 merged");
    const resumed = session({ branch: first.entries });
    await resumed.emit("session_start");
    await resumed.tick();
    expect(resumed.sent).toHaveLength(1);
    expect(resumed.sent[0].text).toContain("PR 12 merged");
    expect(resumed.sent[0].text).not.toContain("the review is yours");
    await resumed.tick();
    expect(resumed.sent).toHaveLength(1);
  });

  test("a missing or broken channel file never throws out of the timer", async () => {
    const s = session();
    await s.emit("session_start");
    rmSync(allHands);
    mkdirSync(postbox);
    await s.tick();
    post(watercooler, "2026-12-16 10:05 [other] @lead the review is yours");
    await s.tick();
    expect(s.sent).toHaveLength(1);
  });

  test("only a hired main session has a timer, and a switch or shutdown stops it", async () => {
    for (const odd of [session({ kind: "sub" }), session({ name: "just a session" })]) {
      await odd.emit("session_start");
      expect(odd.timers).toHaveLength(0);
    }
    const s = session();
    await s.emit("session_start");
    expect(s.timers).toHaveLength(1);
    await s.emit("session_switch");
    expect(s.timers.map(timer => timer.cleared)).toEqual([true, false]);
    await s.emit("session_shutdown");
    expect(s.timers.at(-1).cleared).toBe(true);
  });
});
