// Tests for botco/watch.ts with a fake gh: a PR is a value in a map, and a pass reads a throwaway
// bank and state folder under the temp dir, never the real ones. Run: node --test botco/watch.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { add, list, type Pr, rm, run } from "./watch.ts";

const url = "https://github.com/acme/widgets/pull/7";
const other = "https://github.com/acme/widgets/pull/8";

let dir: string;
let root: string;
let stateDir: string;
let local: string;
const prs = new Map<string, Pr>();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "botco-watch-test-"));
  root = join(dir, "bank");
  stateDir = join(dir, "state");
  local = join(root, "shipit", "local");
  mkdirSync(local, { recursive: true });
  hire("shipit", "lane");
  hire("shipit", "review");
  prs.clear();
});

afterEach(() => {
  chmodSync(local, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

// gh's shapes: a check run, a review, a PR.
const checkRun = (name: string, conclusion: string | null, startedAt = "2026-12-16T10:00:00Z") => ({
  name,
  workflowName: "CI",
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion: conclusion ?? "",
  startedAt,
});
const review = (id: string, login: string, state: string) => ({ id, state, author: { login } });
const pr = (over: Partial<Pr> = {}): Pr => ({
  state: "OPEN",
  headRefOid: "a1b2c3d4e5f6a7b8",
  reviews: [],
  statusCheckRollup: [],
  ...over,
});

const prView = async (at: string) => {
  const found = prs.get(at);
  if (!found) throw new Error(`gh: no pull request at ${at}`);
  return structuredClone(found);
};
const at = new Date(2026, 11, 16, 21, 5);
// gh is signed in as "me" unless a test says otherwise.
const me = async () => "me";
const pass = (view = prView, viewer = me) => run({ root, stateDir, prView: view, viewer, now: () => at });

const watch = (...urls: string[]) => writeFileSync(join(local, "watch-lane.txt"), urls.map(u => `${u}\n`).join(""));
const watched = () => readFileSync(join(local, "watch-lane.txt"), "utf8").split("\n").filter(Boolean);
const postbox = () => {
  const file = join(local, "postbox-lane.md");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};
const line = (text: string) => `2026-12-16 21:05 [postman] ${text}`;

// A manager is what its notes file makes one (omp/hire.ts), and `add` wants one.
const hire = (org: string, swimlane: string) => {
  mkdirSync(join(root, org, "local"), { recursive: true });
  writeFileSync(join(root, org, "local", `lead-notes-${swimlane}.md`), "");
};
const addPr = (org: string, swimlane: string, target: string) => add({ root, stateDir, prView }, org, swimlane, target);
const rmPr = (org: string, swimlane: string, target: string) => rm({ root, stateDir }, org, swimlane, target);

test("the first pass over a PR listed by hand only records how it stands", async () => {
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")], statusCheckRollup: [checkRun("lint", "SUCCESS")] }));
  watch(url);
  const result = await pass();
  assert.deepEqual(result.posted, []);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(postbox(), []);
  // ...and the second pass, with nothing changed, still has nothing to say.
  assert.deepEqual((await pass()).posted, []);
  assert.deepEqual(postbox(), []);
});

test("CI finishing posts one line, once", async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS"), checkRun("test", null)] }));
  watch(url);
  await pass();
  // One check going green is not news.
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS"), checkRun("test", null), checkRun("e2e", null)] }));
  await pass();
  assert.deepEqual(postbox(), []);

  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS"), checkRun("test", "SUCCESS"), checkRun("e2e", "SKIPPED")] }));
  const result = await pass();
  assert.deepEqual(result.posted, [{ org: "shipit", swimlane: "lane", text: "acme/widgets#7: CI passed on a1b2c3d" }]);
  assert.deepEqual(postbox(), [line("acme/widgets#7: CI passed on a1b2c3d")]);

  await pass();
  await pass();
  assert.equal(postbox().length, 1);
});

test("a failed CI names the failing checks, sorted, and a long list is cut", async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", null)] }));
  watch(url);
  await pass();
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", "FAILURE"), checkRun("lint", "TIMED_OUT"), checkRun("e2e", "SUCCESS")] }));
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: CI failed on a1b2c3d: lint, test")]);

  prs.set(url, pr({ headRefOid: "ffffffff00", statusCheckRollup: "abcdefg".split("").map(name => checkRun(name, "FAILURE")) }));
  await pass();
  assert.equal(postbox()[1], line("acme/widgets#7: CI failed on fffffff: a, b, c, d, e and 2 more"));
});

test("a re-run replaces the run it re-ran, and commit statuses count", async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", null)] }));
  watch(url);
  await pass();
  // The failed first run is still listed beside the passing re-run of the same job.
  prs.set(
    url,
    pr({
      statusCheckRollup: [
        checkRun("test", "FAILURE", "2026-12-16T10:00:00Z"),
        checkRun("test", "SUCCESS", "2026-12-16T10:30:00Z"),
        { context: "ci/other", state: "SUCCESS", startedAt: "2026-12-16T10:00:00Z" },
      ],
    }),
  );
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: CI passed on a1b2c3d")]);

  // A commit status that is still pending keeps CI unfinished.
  prs.set(url, pr({ headRefOid: "bbbbbbbb", statusCheckRollup: [checkRun("test", "SUCCESS"), { context: "ci/other", state: "PENDING" }] }));
  await pass();
  assert.equal(postbox().length, 1);
});

test("a push is news only once its CI finishes", async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", "SUCCESS")] }));
  watch(url);
  await pass();
  // The new head has no checks yet, then a running one.
  prs.set(url, pr({ headRefOid: "bbbbbbbbbbbb", statusCheckRollup: [] }));
  await pass();
  prs.set(url, pr({ headRefOid: "bbbbbbbbbbbb", statusCheckRollup: [checkRun("test", null)] }));
  await pass();
  assert.deepEqual(postbox(), []);
  prs.set(url, pr({ headRefOid: "bbbbbbbbbbbb", statusCheckRollup: [checkRun("test", "SUCCESS")] }));
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: CI passed on bbbbbbb")]);
});

test("a commit status named reviews, pending until approval, is not CI", async () => {
  const pending = { context: "reviews", state: "PENDING", startedAt: "2026-12-16T10:00:00Z" };
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", null), pending] }));
  watch(url);
  await pass();
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", "SUCCESS"), pending] }));
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: CI passed on a1b2c3d")]);

  // Nor does it fail CI when it errors; the other statuses still count.
  prs.set(
    url,
    pr({
      headRefOid: "bbbbbbbb",
      statusCheckRollup: [checkRun("test", "SUCCESS"), { context: "reviews", state: "ERROR" }, { context: "ci/other", state: "FAILURE" }],
    }),
  );
  await pass();
  assert.equal(postbox()[1], line("acme/widgets#7: CI failed on bbbbbbb: ci/other"));

  // Only the commit status is set aside: a check run that happens to be named reviews is CI.
  prs.set(url, pr({ headRefOid: "cccccccc", statusCheckRollup: [checkRun("test", "SUCCESS"), checkRun("reviews", null)] }));
  await pass();
  assert.equal(postbox().length, 2);
});

test("every finished run of CI is told, a re-run that fails again too", async () => {
  const [t0, t1, t2, t3] = ["10:00", "10:30", "11:00", "11:30"].map(time => `2026-12-16T${time}:00Z`);
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS", t0), checkRun("test", null, t0)] }));
  watch(url);
  await pass();
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS", t0), checkRun("test", "FAILURE", t0)] }));
  await pass();

  // A pass catches the re-run in progress, which is not news, and then its failure, which is.
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS", t0), checkRun("test", "FAILURE", t0), checkRun("test", null, t1)] }));
  await pass();
  assert.equal(postbox().length, 1);
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS", t0), checkRun("test", "FAILURE", t0), checkRun("test", "FAILURE", t1)] }));
  await pass();

  // Another re-run starts and fails between two passes, so no pass sees it pending.
  prs.set(
    url,
    pr({ statusCheckRollup: [checkRun("lint", "SUCCESS", t0), checkRun("test", "FAILURE", t1), checkRun("test", "FAILURE", t2)] }),
  );
  await pass();
  await pass();
  await pass();
  assert.deepEqual(postbox(), [
    line("acme/widgets#7: CI failed on a1b2c3d: test"),
    line("acme/widgets#7: CI failed on a1b2c3d: test"),
    line("acme/widgets#7: CI failed on a1b2c3d: test"),
  ]);

  // And the re-run that passes.
  prs.set(url, pr({ statusCheckRollup: [checkRun("lint", "SUCCESS", t0), checkRun("test", "FAILURE", t2), checkRun("test", "SUCCESS", t3)] }));
  await pass();
  await pass();
  assert.equal(postbox().length, 4);
  assert.equal(postbox()[3], line("acme/widgets#7: CI passed on a1b2c3d"));
});

test("each new review posts once, with who and what", async () => {
  prs.set(url, pr({ reviews: [review("r1", "ana", "COMMENTED")] }));
  watch(url);
  await pass();
  prs.set(
    url,
    pr({
      reviews: [
        review("r1", "ana", "COMMENTED"),
        review("r2", "bo", "APPROVED"),
        review("r3", "cy", "CHANGES_REQUESTED"),
        review("r4", "di", "COMMENTED"),
        review("r5", "ed", "PENDING"),
        review("r6", "fay", "DISMISSED"),
      ],
    }),
  );
  await pass();
  assert.deepEqual(postbox(), [
    line("acme/widgets#7: bo approved"),
    line("acme/widgets#7: cy requested changes"),
    line("acme/widgets#7: di commented"),
  ]);

  // The pending review, once sent, is new; the others are not.
  prs.set(
    url,
    pr({
      reviews: [
        review("r1", "ana", "COMMENTED"),
        review("r2", "bo", "APPROVED"),
        review("r3", "cy", "CHANGES_REQUESTED"),
        review("r4", "di", "COMMENTED"),
        review("r5", "ed", "APPROVED"),
        review("r6", "fay", "DISMISSED"),
      ],
    }),
  );
  await pass();
  await pass();
  assert.equal(postbox().length, 4);
  assert.equal(postbox()[3], line("acme/widgets#7: ed approved"));
});

test("the viewer's own reviews are not news", async () => {
  prs.set(url, pr({ reviews: [review("r1", "ana", "COMMENTED")] }));
  watch(url);
  await pass();
  // A manager's replies on its PR are reviews by the account gh is signed in as; logins have no case.
  prs.set(
    url,
    pr({
      reviews: [
        review("r1", "ana", "COMMENTED"),
        review("r2", "me", "COMMENTED"),
        review("r3", "ME", "CHANGES_REQUESTED"),
        review("r4", "bo", "APPROVED"),
      ],
    }),
  );
  await pass();
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: bo approved")]);
});

test("the gh login is asked once per pass, and not at all when no PR is watched", async () => {
  let asks = 0;
  const counted = async () => {
    asks++;
    return "me";
  };
  await pass(prView, counted);
  assert.equal(asks, 0);

  prs.set(url, pr());
  prs.set(other, pr());
  watch(url, other);
  await pass(prView, counted);
  await pass(prView, counted);
  assert.equal(asks, 2);
});

test("when gh doesn't work the pass says so once, looks at no PR, and the next pass tells it all", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  watch(url, other);
  await pass();
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  prs.set(other, pr({ state: "MERGED" }));
  let looked = 0;
  const counting = async (target: string) => {
    looked++;
    return prView(target);
  };
  const signedOut = async (): Promise<string> => {
    throw new Error("HTTP 401: Requires authentication");
  };
  const failed = await pass(counting, signedOut);
  assert.deepEqual(failed.errors, ["gh is not working (HTTP 401: Requires authentication); no PR was looked at"]);
  assert.equal(looked, 0);
  assert.deepEqual(postbox(), []);
  assert.deepEqual(watched(), [url, other]);
  assert.equal(existsSync(join(stateDir, "lock")), false);

  await pass();
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: ana approved"), line("acme/widgets#8: merged (dropped from your watch list)")]);
});

test("run's log lines each start with the time, gh's multi-line error included", () => {
  const home = join(dir, "home");
  const lists = join(home, ".brain/memory-bank/personal/projects/generic/acme/local");
  mkdirSync(lists, { recursive: true });
  writeFileSync(join(lists, "watch-lane.txt"), `${url}\n`);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho 'HTTP 401: Requires authentication' >&2\necho 'Try: gh auth login' >&2\nexit 1\n");
  chmodSync(join(bin, "gh"), 0o755);
  const ran = spawnSync(process.execPath, [join(import.meta.dirname, "watch.ts"), "run"], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    encoding: "utf8",
  });
  assert.equal(ran.status, 1);
  assert.equal(ran.stdout, "");
  assert.match(
    ran.stderr,
    /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d botco watch: gh is not working \(HTTP 401: Requires authentication Try: gh auth login\); no PR was looked at\n$/,
  );
});

test("merged posts once and drops that PR from the list, not the others", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  watch(url, other);
  await pass();
  prs.set(url, pr({ state: "MERGED" }));
  const result = await pass();
  assert.equal(result.posted.length, 1);
  assert.deepEqual(postbox(), [line("acme/widgets#7: merged (dropped from your watch list)")]);
  assert.deepEqual(watched(), [other]);

  await pass();
  assert.equal(postbox().length, 1);
  const state = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(Object.hasOwn(state, `shipit/lane/${url}`), false);
});

test("closed posts once and drops the PR; reviews and CI that came with it are told first", async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", null)] }));
  watch(url);
  await pass();
  prs.set(url, pr({ state: "CLOSED", reviews: [review("r1", "ana", "CHANGES_REQUESTED")], statusCheckRollup: [checkRun("test", "FAILURE")] }));
  await pass();
  assert.deepEqual(postbox(), [
    line("acme/widgets#7: ana requested changes"),
    line("acme/widgets#7: CI failed on a1b2c3d: test"),
    line("acme/widgets#7: closed without merging (dropped from your watch list)"),
  ]);
  assert.deepEqual(watched(), []);
});

test("a PR already merged at first sight is told once, then dropped", async () => {
  prs.set(url, pr({ state: "MERGED", reviews: [review("r1", "ana", "APPROVED")] }));
  watch(url);
  await pass();
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: merged (dropped from your watch list)")]);
  assert.deepEqual(watched(), []);
});

test("a gh failure writes nothing, and the other PRs still go through", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  watch(url, other);
  await pass();

  prs.delete(url);
  prs.set(other, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  const result = await pass();
  assert.deepEqual(result.errors, [`shipit/lane ${url}: gh: no pull request at ${url}`]);
  assert.deepEqual(postbox(), [line("acme/widgets#8: ana approved")]);
  assert.deepEqual(watched(), [url, other]);

  // It is looked at again next pass, and what it missed in between is still there to tell.
  prs.set(url, pr({ state: "MERGED" }));
  const again = await pass();
  assert.deepEqual(again.errors, []);
  assert.deepEqual(postbox(), [line("acme/widgets#8: ana approved"), line("acme/widgets#7: merged (dropped from your watch list)")]);
});

test("an event whose line can't be written is kept for the next pass", async () => {
  prs.set(url, pr());
  watch(url);
  await pass();
  // A folder where the postbox should be makes the append fail.
  mkdirSync(join(local, "postbox-lane.md"));
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  const failed = await pass();
  assert.equal(failed.errors.length, 1);
  assert.deepEqual(failed.posted, []);

  rmSync(join(local, "postbox-lane.md"), { recursive: true });
  await pass();
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: ana approved")]);
});

// Root can write anywhere, so there is no folder to make read-only for it.
test("a list that can't be rewritten doesn't tell the merge again", { skip: process.getuid?.() === 0 }, async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", null)] }));
  watch(url);
  await pass();
  // The postbox exists, so appending to it works in a folder nothing can be created in.
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", "SUCCESS")] }));
  await pass();
  prs.set(url, pr({ state: "MERGED", statusCheckRollup: [checkRun("test", "SUCCESS")] }));
  chmodSync(local, 0o555);
  const failed = await pass();
  assert.equal(failed.errors.length, 1);
  assert.equal(postbox().length, 2);

  chmodSync(local, 0o755);
  await pass();
  await pass();
  assert.equal(postbox().length, 2);
  assert.deepEqual(watched(), []);
});

test("a PR taken off its list is forgotten; adding it again records it as it then stands", async () => {
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  await addPr("shipit", "lane", url);
  await rmPr("shipit", "lane", url);
  await pass();
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"))), []);

  // A review lands while it isn't watched: added again, it is known, and the next one is news.
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED"), review("r2", "bo", "APPROVED")] }));
  await addPr("shipit", "lane", url);
  await pass();
  assert.deepEqual(postbox(), []);
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED"), review("r2", "bo", "APPROVED"), review("r3", "cy", "COMMENTED")] }));
  await pass();
  assert.deepEqual(postbox(), [line("acme/widgets#7: cy commented")]);
});

test("two overlapping passes post once", async () => {
  prs.set(url, pr());
  watch(url);
  await pass();
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  // The first pass takes the lock and waits at gh; the second starts while it does. Only the
  // first waits: a second pass the lock failed to stop then finishes and posts, which fails the
  // test, instead of waiting for a gate that only this test opens.
  const gate = Promise.withResolvers<void>();
  let asked = 0;
  const held = async (at: string) => {
    if (asked++ === 0) await gate.promise;
    return prView(at);
  };
  const first = pass(held);
  const second = await pass(held);
  assert.equal(second.skipped, true);
  gate.resolve();
  assert.equal((await first).skipped, false);
  assert.deepEqual(postbox(), [line("acme/widgets#7: ana approved")]);
  // The lock is released: the next pass runs.
  assert.equal((await pass()).skipped, false);
});

test("a lock left by a dead pass or a stuck one is taken over; a live one is respected", async () => {
  prs.set(url, pr());
  watch(url);
  await pass();
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  const lock = join(stateDir, "lock");

  // Held by this live process a moment ago: skipped, and the lock stays.
  writeFileSync(lock, String(process.pid));
  assert.equal((await pass()).skipped, true);
  assert.equal(existsSync(lock), true);
  assert.deepEqual(postbox(), []);

  // Held by a pid that has exited.
  writeFileSync(lock, String(spawnSync("true").pid));
  assert.equal((await pass()).skipped, false);
  assert.equal(postbox().length, 1);
  assert.equal(existsSync(lock), false);

  // Held by a live pid that has not finished a PR in ten minutes.
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED"), review("r2", "bo", "APPROVED")] }));
  writeFileSync(lock, String(process.pid));
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lock, old, old);
  assert.equal((await pass()).skipped, false);
  assert.equal(postbox().length, 2);
});

test("a state file that can't be read stops the pass instead of starting over", async () => {
  prs.set(url, pr());
  watch(url);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "state.json"), "{ not json");
  await assert.rejects(pass(), /not readable/);
  // The lock does not outlive the failed pass.
  assert.equal(existsSync(join(stateDir, "lock")), false);
});

test("add checks the URL, the org and the manager, and doing it twice adds one line", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  assert.match(await addPr("shipit", "lane", url), /^watching/);
  assert.match(await addPr("shipit", "lane", url), /^already watching/);
  assert.deepEqual(watched(), [url]);

  await assert.rejects(addPr("shipit", "lane", "https://github.com/acme/widgets/issues/7"), /not a PR URL/);
  await assert.rejects(addPr("shipit", "lane", `${url}/files`), /not a PR URL/);
  await assert.rejects(addPr("nope", "lane", url), /no local\/ folder/);
  await assert.rejects(addPr("Ship It", "lane", url), /kebab-case/);
  await assert.rejects(addPr("shipit", "../lane", url), /kebab-case/);
  // A swimlane with no lead-notes file has no manager to tell.
  await assert.rejects(addPr("shipit", "nobody", url), /shipit\/nobody is not a manager/);
  assert.deepEqual(watched(), [url]);
  assert.equal(existsSync(join(local, "watch-nobody.txt")), false);

  // A list edited by hand without a final newline still gets its own line.
  writeFileSync(join(local, "watch-lane.txt"), other);
  await addPr("shipit", "lane", url);
  assert.deepEqual(watched(), [other, url]);
});

test("add takes the first look, so what happens before the first pass is told", async () => {
  prs.set(url, pr({ statusCheckRollup: [checkRun("test", null)], reviews: [review("r1", "ana", "COMMENTED")] }));
  assert.match(await addPr("shipit", "lane", url), /^watching/);
  prs.set(
    url,
    pr({
      statusCheckRollup: [checkRun("test", "SUCCESS")],
      reviews: [review("r1", "ana", "COMMENTED"), review("r2", "bo", "APPROVED")],
    }),
  );
  const result = await pass();
  // Ana's review was there when it was added, so it isn't news.
  assert.deepEqual(
    result.posted.map(({ text }) => text),
    ["acme/widgets#7: bo approved", "acme/widgets#7: CI passed on a1b2c3d"],
  );
});

test("add of a PR gh can't read says so, and watches nothing", async () => {
  await assert.rejects(addPr("shipit", "lane", url), /^Error: gh can't read https:\/\/github.com\/acme\/widgets\/pull\/7 \(gh: no pull request at .*\); not watching it$/);
  assert.deepEqual(list(root), []);
  assert.equal(existsSync(join(stateDir, "state.json")), false);
  assert.equal(existsSync(join(stateDir, "lock")), false);
});

test("rm removes one PR, and a PR that isn't watched is a no-op", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  await addPr("shipit", "lane", url);
  await addPr("shipit", "lane", other);
  assert.match(await rmPr("shipit", "lane", url), /^stopped watching/);
  assert.deepEqual(watched(), [other]);
  assert.match(await rmPr("shipit", "lane", url), /^not watching/);
  assert.match(await rmPr("shipit", "nobody", url), /^not watching/);
  assert.deepEqual(watched(), [other]);
});

test("list shows every manager's PRs, or one manager's", async () => {
  hire("other-org", "lane");
  prs.set(url, pr());
  prs.set(other, pr());
  await addPr("shipit", "lane", url);
  await addPr("shipit", "review", other);
  await addPr("other-org", "lane", url);
  assert.deepEqual(list(root), [`other-org lane ${url}`, `shipit lane ${url}`, `shipit review ${other}`]);
  assert.deepEqual(list(root, "shipit", "review"), [`shipit review ${other}`]);
  assert.deepEqual(list(root, "shipit", "nobody"), []);
});

test("a file in the bank's top level, and an org with no local/ folder, are skipped", async () => {
  // The real bank has a .gitkeep beside its orgs. An org may also have no local/ yet, or a file
  // where it should be.
  writeFileSync(join(root, ".gitkeep"), "");
  mkdirSync(join(root, "no-local-org"));
  mkdirSync(join(root, "odd-org"));
  writeFileSync(join(root, "odd-org", "local"), "");
  prs.set(url, pr());
  await addPr("shipit", "lane", url);
  assert.deepEqual(list(root), [`shipit lane ${url}`]);
  assert.deepEqual((await pass()).errors, []);
  prs.set(url, pr({ state: "MERGED" }));
  await pass();
  assert.equal(postbox().length, 1);

  // Adding to one of them says why it can't, instead of failing on the path.
  writeFileSync(join(root, "stray"), "");
  for (const org of ["no-local-org", "odd-org", "stray"]) {
    await assert.rejects(addPr(org, "lane", url), /no local\/ folder/);
  }
});

test("the lists of every org and swimlane are watched, each posting to its own postbox", async () => {
  hire("other-org", "lane");
  prs.set(url, pr());
  await addPr("shipit", "lane", url);
  await addPr("shipit", "review", url);
  await addPr("other-org", "lane", url);
  await pass();
  prs.set(url, pr({ state: "MERGED" }));
  const result = await pass();
  assert.deepEqual(result.posted.map(({ org, swimlane }) => `${org}/${swimlane}`).sort(), ["other-org/lane", "shipit/lane", "shipit/review"]);
  assert.equal(postbox().length, 1);
  assert.equal(readFileSync(join(local, "postbox-review.md"), "utf8"), `${line("acme/widgets#7: merged (dropped from your watch list)")}\n`);
  assert.match(readFileSync(join(root, "other-org", "local", "postbox-lane.md"), "utf8"), /merged/);
});

test("a line in a list that isn't a PR URL is reported each pass and the rest is watched", async () => {
  prs.set(url, pr());
  watch("https://example.com/not-a-pr", url);
  const first = await pass();
  assert.equal(first.errors.length, 1);
  assert.match(first.errors[0], /not a PR URL/);
  prs.set(url, pr({ state: "MERGED" }));
  await pass();
  assert.equal(postbox().length, 1);
});

test("each PR a pass finishes counts as progress, so a long pass doesn't look stuck", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  watch(url, other);
  await pass();
  const lock = join(stateDir, "lock");
  let looked = 0;
  let ageWhenAsked = 0;
  // Four and a half minutes after the pass began, as far as the lock file can tell.
  const slow = async (target: string) => {
    if (looked++ === 0) {
      const old = new Date(Date.now() - 4.5 * 60_000);
      utimesSync(lock, old, old);
    } else {
      ageWhenAsked = Date.now() - statSync(lock).mtimeMs;
    }
    return prView(target);
  };
  await pass(slow);
  assert.equal(looked, 2);
  assert.ok(ageWhenAsked < 60_000, `the lock was ${ageWhenAsked} ms old at the second PR`);
});

test("a pass whose lock was taken over stops before its next PR, and leaves that lock alone", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  watch(url, other);
  await pass();
  prs.set(url, pr({ reviews: [review("r1", "ana", "APPROVED")] }));
  prs.set(other, pr({ reviews: [review("r2", "bo", "APPROVED")] }));
  const lock = join(stateDir, "lock");
  let looked = 0;
  // While the first PR is being looked at, another pass takes the lock over.
  const taken = async (target: string) => {
    if (looked++ === 0) writeFileSync(lock, "999999");
    return prView(target);
  };
  const result = await pass(taken);
  assert.equal(looked, 1);
  assert.deepEqual(result.errors, ["another pass took over the lock; this one stopped"]);
  assert.deepEqual(postbox(), [line("acme/widgets#7: ana approved")]);
  assert.equal(readFileSync(lock, "utf8"), "999999");
});

// Runs `act` while a pass sits at gh with the lock held, and says whether `act` was done before
// the pass was.
async function duringPass(act: () => Promise<unknown>): Promise<boolean> {
  const gate = Promise.withResolvers<void>();
  let asked = 0;
  const held = async (target: string) => {
    if (asked++ === 0) await gate.promise;
    return prView(target);
  };
  const running = pass(held);
  let done = false;
  const acting = act().then(() => {
    done = true;
  });
  await new Promise(resolve => setTimeout(resolve, 250));
  const early = done;
  gate.resolve();
  await running;
  await acting;
  return early;
}

test("add and rm wait for a pass that is running, so its drop of a merged PR can't undo them", async () => {
  prs.set(url, pr());
  prs.set(other, pr());
  watch(url);
  await pass();
  prs.set(url, pr({ state: "MERGED" }));
  assert.equal(await duringPass(() => addPr("shipit", "lane", other)), false);
  assert.deepEqual(watched(), [other]);

  watch(url, other);
  assert.equal(await duringPass(() => rmPr("shipit", "lane", other)), false);
  assert.deepEqual(watched(), []);
});

test("add and rm say so when a pass still has the lock after their wait, and leave it alone", async () => {
  prs.set(url, pr());
  mkdirSync(stateDir, { recursive: true });
  const lock = join(stateDir, "lock");
  writeFileSync(lock, String(process.pid));
  await assert.rejects(add({ root, stateDir, prView, lockWaitMs: 150 }, "shipit", "lane", url), /pass is still running/);
  await assert.rejects(rm({ root, stateDir, lockWaitMs: 150 }, "shipit", "lane", url), /pass is still running/);
  assert.deepEqual(list(root), []);
  assert.equal(readFileSync(lock, "utf8"), String(process.pid));
});
