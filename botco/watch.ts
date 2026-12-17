// botco's PR watcher: the one process outside omp that follows the pull requests managers are
// waiting on, so news of one reaches a manager even while its tab is idle, closed or restarted.
// A manager adds a PR with `botco watch add <org> <swimlane> <pr-url>`; launchd then runs this
// file with `run` every two minutes (botco/install). A pass asks gh how each watched PR stands
// and appends a line to that manager's postbox, <org>/local/postbox-<swimlane>.md, for each thing
// that happened since the last pass: CI finishing on the current head commit, a new review, the
// merge, or the close. omp/hire.ts reads the postbox and delivers it; only this file writes it.
//
// - A postbox line is "YYYY-MM-DD HH:MM [postman] <text>", addressed to the manager whose
//   swimlane names the file. A pass that finds nothing new adds nothing, and a PR that changed in
//   ways nobody needs to hear about (one check going green, a push) adds nothing either.
// - How each PR stood at the last pass is saved in one file, so nothing is told twice across
//   restarts. `add` takes the first look itself, under the lock: news between the add and the
//   first pass is told, and a PR gh can't read is not watched. A PR listed by hand has no saved
//   state, so its first pass only records it, except a PR already merged or closed, which is
//   told once: its end may have come after the add.
// - CI is told when it finishes on the current head commit, and again when a re-run finishes: the
//   newest check start is saved with the result, and a re-run moves it. A commit status named
//   "reviews", which some repos leave pending until approval, is not CI; reviews are told on
//   their own.
// - A line is appended first and the state saved after, so a crash between them tells an event
//   again rather than losing it. A merged or closed PR is dropped from its list once told.
// - A failing gh call (network, a deleted PR) goes to stderr and the pass goes on; it never writes
//   into a postbox, and that PR is looked at again next pass.
// - A pass starts by asking gh who it is signed in as. That checks that gh works (signed in,
//   online) and gives the login: a review by that account is not news, since a manager's replies
//   on its own PR are reviews too. If gh doesn't work, one error says so, no PR is looked at, and
//   the next pass tries again.
// - Passes can overlap (launchd's and one run by hand), and `add` and `rm` rewrite the lists, so
//   all of them take a lock file in the state folder, one at a time. A pass checks before each PR
//   that the lock is still its own and stops if not, and releases only a lock that is. A run that
//   died holding it loses it at once; one that is stuck, after five minutes without finishing a PR.
// - What `run` prints is launchd's log, so every line of it starts with the time.
// - Runs on node 24, which runs this file as it is: erasable TypeScript only (no enums or
//   namespaces) and nothing but node's own modules. launchd's login shell finds node on its PATH.
import { execFile } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const bank = join(homedir(), ".brain/memory-bank/personal/projects/generic");
const stateDir = join(homedir(), ".local/state/botco-watch");

const prUrl = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;
// The same names bin/botco's hire accepts.
const kebab = /^[a-z0-9][a-z0-9-]*$/;
const ghTimeoutMs = 60_000;
const lockStaleMs = 5 * 60_000;
// How long `add` and `rm` wait for a pass that is running before giving up.
const waitForLockMs = 30_000;
// More failing checks than this are named in part, so a postbox line stays a line.
const namedChecks = 5;

// One check on a PR's head commit as gh prints it. A check run has a name, a workflow, a status
// and, once finished, a conclusion; a commit status has a context and a state.
type Check = {
  name?: string;
  context?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  startedAt?: string;
};

// What `gh pr view --json state,headRefOid,reviews,statusCheckRollup` prints, less the unused.
export type Pr = {
  state: string;
  headRefOid: string;
  reviews: { id: string; state: string; author: { login: string } | null }[];
  statusCheckRollup: Check[] | null;
};

// How a PR stood at the last pass. `ran` is the newest start among its current checks: a re-run
// moves it, so CI finishing again on the same commit is told. `ended` marks one told as merged or
// closed but not yet off its list, so a list that can't be written doesn't make that be told
// again every pass.
type Saved = {
  head: string;
  ran: string;
  ci: "pending" | "passed" | "failed";
  failing: string[];
  reviews: string[];
  ended?: true;
};

type Entry = { org: string; swimlane: string; url: string; name: string; local: string; file: string };

export type Deps = {
  // The bank's projects/generic folder, and the folder for the state file and the lock.
  root: string;
  stateDir: string;
  prView: (url: string) => Promise<Pr>;
  // The login gh is signed in as. A pass asks it first, which doubles as the check that gh works.
  viewer: () => Promise<string>;
  now?: () => Date;
};

export type Result = {
  posted: { org: string; swimlane: string; text: string }[];
  errors: string[];
  // Another pass held the lock.
  skipped: boolean;
};

const two = (n: number) => String(n).padStart(2, "0");
const stamp = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Whether path is a folder. A missing one is not, and neither is one below a file: the bank's
// top level has a .gitkeep file, and every entry there is looked at as an org.
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

// Writes a file so that a reader, or a crash, sees the old one or the new one, never half.
function writeAtomic(path: string, text: string) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

// The watch lists: one PR URL per line in <org>/local/watch-<swimlane>.txt.
function watchFiles(root: string): { org: string; swimlane: string; local: string; file: string }[] {
  const found = [];
  const orgs = existsSync(root) ? readdirSync(root).sort() : [];
  for (const org of orgs) {
    const local = join(root, org, "local");
    if (!isDirectory(local)) continue;
    for (const name of readdirSync(local).sort()) {
      const swimlane = name.match(/^watch-(.+)\.txt$/)?.[1];
      if (swimlane) found.push({ org, swimlane, local, file: join(local, name) });
    }
  }
  return found;
}

function readUrls(file: string): string[] {
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .map(line => line.trim())
        .filter(Boolean)
    : [];
}

function writeUrls(file: string, urls: string[]) {
  writeAtomic(file, urls.map(url => `${url}\n`).join(""));
}

function checkNames(org: string, swimlane: string) {
  if (!kebab.test(org) || !kebab.test(swimlane)) {
    throw new Error("org and swimlane names are kebab-case, e.g. bp-done-rollout and code-review");
  }
}

// Where `add` and `rm` work: the bank, and the state folder whose lock they take, so that a pass
// can't rewrite a list or the state out from under them. A pass that is running is waited for.
type Where = { root: string; stateDir: string; lockWaitMs?: number };

export async function add(
  where: Where & Pick<Deps, "prView">,
  org: string,
  swimlane: string,
  url: string,
): Promise<string> {
  checkNames(org, swimlane);
  if (!prUrl.test(url)) throw new Error(`${url} is not a PR URL like https://github.com/<owner>/<repo>/pull/<n>`);
  const local = join(where.root, org, "local");
  if (!isDirectory(local)) throw new Error(`org ${org} has no local/ folder in the bank (${local})`);
  // A manager is what its notes file makes one (omp/hire.ts); a list for anyone else is nobody's.
  const notes = join(local, `lead-notes-${swimlane}.md`);
  if (!existsSync(notes)) throw new Error(`${org}/${swimlane} is not a manager: ${notes} does not exist`);
  const file = join(local, `watch-${swimlane}.txt`);
  const lock = await takeLockWaiting(where);
  try {
    const have = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (readUrls(file).includes(url)) return `already watching ${url} for ${org}/${swimlane}`;
    let pr: Pr;
    try {
      pr = await where.prView(url);
    } catch (error) {
      throw new Error(`gh can't read ${url} (${why(error)}); not watching it`);
    }
    // The state before the list: if the list can't be written the PR isn't watched, and the next
    // pass forgets the state.
    const stateFile = join(where.stateDir, "state.json");
    const state = loadState(stateFile);
    state[keyOf({ org, swimlane, url })] = snapshot(pr);
    saveState(stateFile, state);
    // A list someone edited by hand may not end in a newline.
    appendFileSync(file, `${have && !have.endsWith("\n") ? "\n" : ""}${url}\n`);
    return `watching ${url} for ${org}/${swimlane}; news of it goes to postbox-${swimlane}.md`;
  } finally {
    lock.release();
  }
}

export async function rm(where: Where, org: string, swimlane: string, url: string): Promise<string> {
  checkNames(org, swimlane);
  const file = join(where.root, org, "local", `watch-${swimlane}.txt`);
  const lock = await takeLockWaiting(where);
  try {
    const urls = readUrls(file);
    if (!urls.includes(url)) return `not watching ${url} for ${org}/${swimlane}; nothing to remove`;
    writeUrls(
      file,
      urls.filter(listed => listed !== url),
    );
    return `stopped watching ${url} for ${org}/${swimlane}`;
  } finally {
    lock.release();
  }
}

// "<org> <swimlane> <url>" per watched PR, of one manager or of all.
export function list(root: string, org?: string, swimlane?: string): string[] {
  if (org !== undefined && swimlane !== undefined) checkNames(org, swimlane);
  return watchFiles(root)
    .filter(watch => org === undefined || (watch.org === org && watch.swimlane === swimlane))
    .flatMap(watch => readUrls(watch.file).map(url => `${watch.org} ${watch.swimlane} ${url}`));
}

// The PRs in every list, one entry each. A line that isn't a PR URL is an error to fix by hand,
// shown every pass until it is.
function readEntries(root: string, errors: string[]): Entry[] {
  const entries: Entry[] = [];
  for (const watch of watchFiles(root)) {
    for (const url of new Set(readUrls(watch.file))) {
      const parts = url.match(prUrl);
      if (!parts) {
        errors.push(`${watch.file}: "${url}" is not a PR URL like https://github.com/<owner>/<repo>/pull/<n>`);
        continue;
      }
      entries.push({ ...watch, url, name: `${parts[1]}/${parts[2]}#${parts[3]}` });
    }
  }
  return entries;
}

const keyOf = ({ org, swimlane, url }: { org: string; swimlane: string; url: string }) => `${org}/${swimlane}/${url}`;

// Takes a PR off its list as it is now: a manager may have added another one since the pass began.
function dropFromList(entry: Entry) {
  const urls = readUrls(entry.file);
  if (urls.includes(entry.url)) {
    writeUrls(
      entry.file,
      urls.filter(url => url !== entry.url),
    );
  }
}

function loadState(file: string): Record<string, Saved> {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    // Starting over would take every PR's current state as already known and drop what happened.
    throw new Error(`${file} is not readable (${why(error)}); fix or delete it`);
  }
}

function saveState(file: string, state: Record<string, Saved>) {
  writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
}

// The checks as they stand now. A re-run replaces the run it re-ran (same workflow and name, the
// later start wins), as `gh pr checks` shows them.
function latestChecks(rollup: Check[]): Check[] {
  const latest = new Map<string, Check>();
  for (const check of rollup) {
    const key = `${check.workflowName ?? ""}\n${check.name ?? check.context ?? ""}`;
    const seen = latest.get(key);
    if (!seen || (check.startedAt ?? "") >= (seen.startedAt ?? "")) latest.set(key, check);
  }
  return [...latest.values()];
}

// gh's names for how a finished check or commit status came out; anything else is not finished.
const verdict: Record<string, "pass" | "fail"> = {
  SUCCESS: "pass",
  NEUTRAL: "pass",
  SKIPPED: "pass",
  FAILURE: "fail",
  ERROR: "fail",
  CANCELLED: "fail",
  TIMED_OUT: "fail",
  ACTION_REQUIRED: "fail",
  STARTUP_FAILURE: "fail",
  STALE: "fail",
};

function outcome(check: Check): "pass" | "fail" | "pending" {
  // A check run has a conclusion once its status is COMPLETED; a commit status just has a state.
  const result = check.status ? (check.status === "COMPLETED" ? check.conclusion : undefined) : check.state;
  return (result && verdict[result]) || "pending";
}

// CI is finished when every check on the head commit has: then it passed, or failed with the
// failing checks' names. A PR with no checks has no CI to finish, so it stays pending. `ran` is
// the newest start among the checks. The "reviews" commit status that some repos post stays
// pending until the PR is approved, so counting it would keep CI from ever finishing; reviews
// are reported on their own.
function ciOf(rollup: Check[] | null): Pick<Saved, "ci" | "failing" | "ran"> {
  const checks = latestChecks((rollup ?? []).filter(check => check.context !== "reviews")).map(check => ({
    check,
    outcome: outcome(check),
  }));
  const ran = checks.reduce((newest, { check }) => ((check.startedAt ?? "") > newest ? (check.startedAt ?? "") : newest), "");
  if (!checks.length || checks.some(({ outcome }) => outcome === "pending")) return { ci: "pending", failing: [], ran };
  const failing = [
    ...new Set(checks.filter(({ outcome }) => outcome === "fail").map(({ check }) => check.name ?? check.context ?? "a check")),
  ].sort();
  return failing.length ? { ci: "failed", failing, ran } : { ci: "passed", failing: [], ran };
}

// A pending review is its author's unsent draft.
const sent = (pr: Pr) => pr.reviews.filter(review => review.state !== "PENDING");

// How a PR stands now, as saved.
function snapshot(pr: Pr): Saved {
  return { head: pr.headRefOid, ...ciOf(pr.statusCheckRollup), reviews: sent(pr).map(review => review.id) };
}

const reviewVerb: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "requested changes",
  COMMENTED: "commented",
};

function nameChecks(names: string[]): string {
  const more = names.length - namedChecks;
  return more > 0 ? `${names.slice(0, namedChecks).join(", ")} and ${more} more` : names.join(", ");
}

// What a PR's new state means since `prev`: the postbox text of each new event, and what to save.
// `me` is the login gh is signed in as.
function step(name: string, prev: Saved | undefined, pr: Pr, me: string): { next: Saved; lines: string[]; ended: boolean } {
  const next = snapshot(pr);
  const ended = pr.state === "MERGED" || pr.state === "CLOSED";
  const lines: string[] = [];
  if (prev) {
    for (const review of sent(pr)) {
      // A dismissed review is remembered but not told. Nor is the viewer's own, such as a
      // manager's reply on its PR; logins are not case-sensitive.
      const verb = reviewVerb[review.state];
      const login = review.author?.login;
      if (verb && !prev.reviews.includes(review.id) && login?.toLowerCase() !== me.toLowerCase()) {
        lines.push(`${name}: ${login ?? "someone"} ${verb}`);
      }
    }
    // A finished CI is news once per head commit and run: a push or a re-run starts it over.
    const changed =
      next.head !== prev.head ||
      next.ran !== prev.ran ||
      next.ci !== prev.ci ||
      next.failing.join("\n") !== prev.failing.join("\n");
    if (next.ci !== "pending" && changed) {
      const sha = next.head.slice(0, 7);
      lines.push(
        next.ci === "passed"
          ? `${name}: CI passed on ${sha}`
          : `${name}: CI failed on ${sha}: ${nameChecks(next.failing)}`,
      );
    }
  }
  if (ended) {
    lines.push(`${name}: ${pr.state === "MERGED" ? "merged" : "closed without merging"} (dropped from your watch list)`);
  }
  return { next, lines, ended };
}

type Lock = {
  // Whether the lock still holds this process's pid. If so it counts as progress, which is what
  // keeps a pass that is busy from looking stuck.
  holds(): boolean;
  // Gives the lock up, but only if it is still this process's: a lock another pass took over is
  // that pass's.
  release(): void;
};

const ownsLock = (path: string) => {
  try {
    return readFileSync(path, "utf8") === String(process.pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

// Takes the lock, or says another pass has it (undefined). A lock is held by the process whose pid
// it holds, and its file time says when that last finished a PR.
function takeLock(stateDir: string): Lock | undefined {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, "lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return {
        holds() {
          if (!ownsLock(path)) return false;
          const at = new Date();
          utimesSync(path, at, at);
          return true;
        },
        release() {
          if (ownsLock(path)) rmSync(path, { force: true });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!lockIsStale(path)) return undefined;
      rmSync(path, { force: true });
    }
  }
  return undefined;
}

// The lock for `add` and `rm`, waiting for the pass that has it: a pass takes seconds.
async function takeLockWaiting({ stateDir, lockWaitMs = waitForLockMs }: Where): Promise<Lock> {
  const until = Date.now() + lockWaitMs;
  for (;;) {
    const lock = takeLock(stateDir);
    if (lock) return lock;
    if (Date.now() >= until) throw new Error(`a watch pass is still running after ${lockWaitMs / 1000} s; try again`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

function lockIsStale(path: string): boolean {
  try {
    if (Date.now() - statSync(path).mtimeMs > lockStaleMs) return true;
    // Empty while its owner is still writing its pid: held.
    const pid = Number.parseInt(readFileSync(path, "utf8"), 10);
    if (!pid) return false;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // No such process, or the lock was released while we looked.
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ESRCH" || code === "ENOENT";
  }
}

// One pass over every watch list.
export async function run({ root, stateDir, prView, viewer, now = () => new Date() }: Deps): Promise<Result> {
  const result: Result = { posted: [], errors: [], skipped: false };
  const lock = takeLock(stateDir);
  if (!lock) return { ...result, skipped: true };
  try {
    const stateFile = join(stateDir, "state.json");
    const state = loadState(stateFile);
    const save = () => saveState(stateFile, state);
    const entries = readEntries(root, result.errors);

    // A PR taken off its list (rm, or by hand) is forgotten. One put on by hand has no saved
    // state, so its first pass only records it.
    const listed = new Set(entries.map(keyOf));
    const forgotten = Object.keys(state).filter(key => !listed.has(key));
    for (const key of forgotten) delete state[key];
    if (forgotten.length) save();

    // gh is asked who it is signed in as, once. If it can't say (signed out, offline), every call
    // after would fail alike: one error says so and the pass ends. With nothing watched there is
    // nothing to ask.
    let me = "";
    if (entries.length) {
      try {
        me = await viewer();
      } catch (error) {
        result.errors.push(`gh is not working (${why(error)}); no PR was looked at`);
        return result;
      }
    }

    const look = async (entry: Entry) => {
      const key = keyOf(entry);
      const prev = state[key];
      let ended = prev?.ended === true;
      if (!ended) {
        const seen = step(entry.name, prev, await prView(entry.url), me);
        if (seen.lines.length) {
          const at = stamp(now());
          appendFileSync(
            join(entry.local, `postbox-${entry.swimlane}.md`),
            seen.lines.map(text => `${at} [postman] ${text}\n`).join(""),
          );
          for (const text of seen.lines) result.posted.push({ org: entry.org, swimlane: entry.swimlane, text });
        }
        ended = seen.ended;
        if (ended) {
          state[key] = { ...seen.next, ended: true };
          save();
        } else if (JSON.stringify(seen.next) !== JSON.stringify(prev)) {
          state[key] = seen.next;
          save();
        }
      }
      if (ended) {
        dropFromList(entry);
        delete state[key];
        save();
      }
    };

    for (const entry of entries) {
      // A pass that took the lock over, taking this one for dead or stuck, is the one to go on.
      if (!lock.holds()) {
        result.errors.push("another pass took over the lock; this one stopped");
        break;
      }
      try {
        await look(entry);
      } catch (error) {
        result.errors.push(`${entry.org}/${entry.swimlane} ${entry.url}: ${why(error)}`);
      }
    }
  } finally {
    lock.release();
  }
  return result;
}

// gh's output for `args`, given up on after a minute so one hung call can't stall every pass.
function gh(args: string[]): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  // Reviews carry their bodies, which can be long.
  execFile("gh", args, { timeout: ghTimeoutMs, maxBuffer: 256 << 20 }, (error, stdout, stderr) => {
    if (!error) resolve(stdout);
    else if ((error as NodeJS.ErrnoException).code === "ENOENT") reject(new Error("gh is not on PATH"));
    else if (error.killed) reject(new Error(`gh took more than ${ghTimeoutMs / 1000} s`));
    else reject(new Error((stderr.trim() || error.message).replace(/\s*\n\s*/g, " ")));
  });
  return promise;
}

// `gh pr view` for one PR.
export async function ghPrView(url: string): Promise<Pr> {
  const stdout = await gh(["pr", "view", url, "--json", "state,headRefOid,reviews,statusCheckRollup"]);
  try {
    const pr = JSON.parse(stdout);
    if (typeof pr.state !== "string" || typeof pr.headRefOid !== "string" || !Array.isArray(pr.reviews)) {
      throw new Error("missing fields");
    }
    return pr;
  } catch (parseError) {
    throw new Error(`gh printed something unexpected for ${url} (${why(parseError)})`);
  }
}

// The login gh is signed in as.
export async function ghViewer(): Promise<string> {
  const login = (await gh(["api", "user", "--jq", ".login"])).trim();
  if (!login) throw new Error("gh printed no login");
  return login;
}

const usage = `usage: botco watch add <org> <swimlane> <pr-url>   watch a PR for that manager
       botco watch rm <org> <swimlane> <pr-url>    stop watching it
       botco watch list [<org> <swimlane>]         the watched PRs, "<org> <swimlane> <pr-url>" per line
       botco watch run                             one pass over every watch list (launchd does this
                                                   every 2 minutes); each event is a line in that
                                                   manager's postbox`;

async function main(argv: string[]): Promise<number> {
  const [verb, ...args] = argv;
  const when = () => {
    const at = new Date();
    return `${stamp(at)}:${two(at.getSeconds())}`;
  };
  try {
    if (verb === "add" && args.length === 3) {
      console.log(await add({ root: bank, stateDir, prView: ghPrView }, args[0], args[1], args[2]));
      return 0;
    }
    if (verb === "rm" && args.length === 3) {
      console.log(await rm({ root: bank, stateDir }, args[0], args[1], args[2]));
      return 0;
    }
    if (verb === "list" && (args.length === 0 || args.length === 2)) {
      const lines = list(bank, args[0], args[1]);
      if (lines.length) console.log(lines.join("\n"));
      else console.error("no PRs are watched");
      return 0;
    }
    if (verb === "run" && args.length === 0) {
      const result = await run({ root: bank, stateDir, prView: ghPrView, viewer: ghViewer });
      const at = when();
      if (result.skipped) console.log(`${at} another pass is running; skipped this one`);
      for (const { org, swimlane, text } of result.posted) console.log(`${at} ${org}/${swimlane} ${text}`);
      for (const error of result.errors) console.error(`${at} botco watch: ${error}`);
      return result.errors.length ? 1 : 0;
    }
  } catch (error) {
    console.error(`${verb === "run" ? `${when()} ` : ""}botco watch: ${why(error)}`);
    return 1;
  }
  const help = verb === "-h" || verb === "--help" || verb === "help";
  (help ? console.log : console.error)(usage);
  return help ? 0 : 2;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
