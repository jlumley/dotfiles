"""Tests for shepherd's task ledger: python3 -m unittest discover -s shepherd

herdr and the clock are faked and every test gets its own state folder, so nothing here
touches a real herdr session or ~/.local/state/shepherd."""
import importlib.machinery
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
loader = importlib.machinery.SourceFileLoader("shepherd_script", str(HERE / "shepherd"))
sh = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(sh)

START = 1_800_000_000


class Clock:
    """Stands in for the time module: time stands still until a test moves it."""

    def __init__(self):
        self.now, self.ns = float(START), 0

    def time(self):
        return self.now

    def time_ns(self):
        self.ns += 1  # note files sort in the order they were written
        return int(self.now) * 10**9 + self.ns

    def sleep(self, seconds):
        self.now += seconds


class FakeHerdr:
    """The herdr CLI calls shepherd makes, answered from a few agents in memory."""

    def __init__(self):
        self.agents = {}  # pane id -> agent record
        self.prompts = []  # (pane, text) of every prompt submitted
        self.screens = {}  # pane id -> what `agent read` shows
        self.reads = 0
        self.starts = "working"  # what a prompted agent turns to; None: it doesn't start
        self.refuse = None  # an error code for the next prompt
        self.calls = []  # the arguments of every call
        self.down = False  # herdr isn't answering
        self.busy = 0  # times more `agent start` finds a new tab's shell still starting
        self.created = 0  # tabs, workspaces and worktrees created, each with a shell pane

    def add(self, pane, status="idle", agent="omp", name=None):
        self.agents[pane] = {
            "pane_id": pane, "agent": agent, "agent_status": status, "name": name,
            "terminal_id": f"term-{pane}", "tab_id": "w1:t1", "workspace_id": "w1", "cwd": "/work",
        }

    def move(self, pane, to):
        """The pane moves to another workspace: a new id, the same terminal."""
        self.agents[to] = {**self.agents.pop(pane), "pane_id": to}

    def find(self, target):
        for a in self.agents.values():
            if target in (a["pane_id"], a["name"]):
                return a
        raise sh.HerdrError("agent_not_found", f"no agent {target}")

    def __call__(self, *args, timeout=30, raw=False):
        if self.down:
            raise sh.HerdrError("timeout", "herdr didn't answer")
        self.calls.append(args)
        if args[:2] == ("api", "snapshot"):
            agents = [dict(a) for a in self.agents.values() if a["agent"]]
            panes = [dict(a) for a in self.agents.values()]
            workspaces = [{"workspace_id": "w1", "label": "main", "number": 1}]
            tabs = [{"tab_id": "w1:t1", "label": "one"}]
            return {"snapshot": {"agents": agents, "panes": panes, "tabs": tabs, "workspaces": workspaces}}
        if args[0] in ("tab", "workspace", "worktree") and args[1] == "create":
            self.created += 1
            pane = f"w1:p{10 + self.created}"
            self.add(pane, status="unknown", agent=None)
            return {"root_pane": {"pane_id": pane}}
        if args[:2] == ("agent", "start"):
            if self.busy:
                self.busy -= 1
                raise sh.HerdrError("agent_pane_busy", "the pane isn't at an interactive shell prompt")
            agent = self.agents[args[args.index("--pane") + 1]]
            agent.update(name=args[2], agent=args[args.index("--kind") + 1], agent_status="idle")
            return {"agent": dict(agent)}
        if args[:2] == ("agent", "get"):
            return {"agent": dict(self.find(args[2]))}
        if args[:2] == ("pane", "get"):
            return {"pane": dict(self.find(args[2]))}
        if args[:2] == ("tab", "get"):
            return {"tab": {"tab_id": args[2], "label": "one"}}
        if args[:2] == ("agent", "read"):
            self.reads += 1
            return self.screens.get(args[2], "")
        if args[:2] == ("agent", "prompt"):
            if self.refuse:
                code, self.refuse = self.refuse, None
                raise sh.HerdrError(code, "refused")
            agent = self.find(args[2])
            self.prompts.append((args[2], args[3]))
            if "--wait" not in args:
                return {}
            if not self.starts:
                raise sh.HerdrError("agent_prompt_stalled", "no turn started")
            agent["agent_status"] = self.starts
            return {"agent": dict(agent)}
        raise AssertionError(f"unexpected herdr call: {args}")


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.herdr = FakeHerdr()
        self.clock = Clock()
        for name, value in {
            "STATE_DIR": self.dir, "INBOX": self.dir / "inbox", "HISTORY": self.dir / "history.jsonl",
            "herdr": self.herdr, "time": self.clock, "checkout": lambda cwd: ("/work", "main"),
        }.items():
            patcher = mock.patch.object(sh, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.herdr.add("w1:p1", name="alpha")
        self.herdr.add("w1:p2", name="beta")

    def run_cli(self, *argv, stdin=""):
        """(stdout, error) of a shepherd command; error is None when it succeeded."""
        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["shepherd", *argv]), mock.patch.object(sys, "stdin", io.StringIO(stdin)):
            try:
                with redirect_stdout(out), redirect_stderr(io.StringIO()):
                    sh.main()
            except SystemExit as e:
                if e.code not in (None, 0):
                    return out.getvalue(), e.code
        return out.getvalue(), None

    def ok(self, *argv, stdin=""):
        out, error = self.run_cli(*argv, stdin=stdin)
        self.assertIsNone(error, f"shepherd {' '.join(argv)} failed: {error}")
        return out

    def fails(self, *argv, stdin=""):
        out, error = self.run_cli(*argv, stdin=stdin)
        self.assertIsNotNone(error, f"shepherd {' '.join(argv)} should have failed; it said: {out}")
        return str(error)

    def event(self, kind, pane, **data):
        payload = json.dumps({"event": kind, "data": {"type": kind, "pane_id": pane, "workspace_id": "w1", **data}})
        with mock.patch.dict(os.environ, {"HERDR_PLUGIN_EVENT_JSON": payload}):
            self.ok("hook")

    def status(self, pane, status):
        """herdr sees an agent's status change and runs the hook."""
        self.herdr.agents[pane]["agent_status"] = status
        self.event("pane_agent_status_changed", pane, agent="omp", agent_status=status)

    def later(self, seconds):
        self.clock.now += seconds

    def notes(self):
        """The notes left since the last call, oldest first."""
        inbox = self.dir / "inbox"
        found = sorted(inbox.glob("*.txt")) if inbox.exists() else []
        texts = [p.read_text() for p in found]
        for p in found:
            p.unlink()
        return texts

    def tasks(self):
        return {t["id"]: t for t in json.loads((self.dir / "state.json").read_text())["tasks"]}

    def history(self):
        path = self.dir / "history.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


class Ledger(Base):
    def test_send_opens_a_task_with_its_record(self):
        out = self.ok("send", "alpha", "--as", "flaky test", "fix", "the", "flaky", "test")
        self.assertIn('t1 "flaky test"', out)
        t = self.tasks()["t1"]
        self.assertEqual(t["state"], "working")
        self.assertEqual(t["status"], "working")
        self.assertEqual((t["pane"], t["terminal"], t["cwd"], t["worktree"], t["branch"]), ("w1:p1", "term-w1:p1", "/work", "/work", "main"))
        self.assertEqual(t["budget"], sh.BUDGET)
        self.assertEqual(t["sent_at"], START)
        self.assertEqual(self.herdr.prompts[0][0], "w1:p1")
        self.assertIn("fix the flaky test", t["prompt"])
        self.assertEqual(t["prompt"], self.herdr.prompts[0][1])

    def test_a_turn_ending_puts_the_task_up_for_review_and_keeps_it(self):
        self.ok("send", "alpha", "--bare", "--as", "x", "do it")
        self.later(60)
        self.status("w1:p1", "done")
        t = self.tasks()["t1"]
        self.assertEqual(t["state"], "review")
        self.assertEqual(t["state_at"], START + 60)
        self.assertIn("review for", self.ok("tasks"))

    def test_the_same_status_twice_moves_nothing(self):
        self.ok("send", "alpha", "do it")
        self.status("w1:p1", "idle")
        self.notes()
        self.status("w1:p1", "idle")
        self.assertEqual(self.notes(), [])

    def test_a_closed_pane_fails_the_task_and_keeps_it_until_closed(self):
        self.ok("send", "alpha", "--as", "x", "do it")
        self.notes()
        self.event("pane_closed", "w1:p1")
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["gone"], t["reported"]), ("failed", "its pane was closed", False))
        self.assertIn("is gone: its pane was closed", self.notes()[0])
        self.assertIn("not closed by you yet", self.ok("tasks"))
        self.ok("close", "t1", "--failed")
        self.assertNotIn("t1", self.tasks())
        self.assertEqual([t["id"] for t in self.history()], ["t1"])
        self.assertIn("t1", self.ok("tasks", "--closed"))
        self.assertNotIn("t1", self.ok("tasks"))

    def test_an_agent_that_stops_fails_its_task(self):
        self.ok("send", "alpha", "do it")
        self.event("pane_agent_detected", "w1:p1", agent=None, released=True)
        self.assertEqual(self.tasks()["t1"]["state"], "failed")
        self.assertEqual(self.tasks()["t1"]["result"], "its agent stopped running")

    def test_a_task_up_for_review_stays_there_when_its_agent_goes(self):
        self.ok("send", "alpha", "--bare", "do it")
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        self.notes()
        self.event("pane_closed", "w1:p1")
        self.event("pane_closed", "w1:p1")
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        self.assertEqual(len(self.notes()), 1)

    def test_herdr_blocked_notes_once(self):
        self.ok("send", "alpha", "do it")
        self.status("w1:p1", "blocked")
        self.status("w1:p1", "blocked")
        self.assertEqual(self.tasks()["t1"]["state"], "blocked")
        self.assertEqual(self.tasks()["t1"]["blocked_by"], "approval")
        self.assertEqual(len([n for n in self.notes() if "is blocked" in n]), 1)
        self.status("w1:p1", "working")
        self.assertEqual(self.tasks()["t1"]["state"], "working")

    def test_a_moved_pane_is_found_by_its_terminal(self):
        self.ok("send", "alpha", "do it")
        self.herdr.move("w1:p1", "w2:p9")
        self.status("w2:p9", "blocked")
        t = self.tasks()["t1"]
        self.assertEqual((t["pane"], t["state"]), ("w2:p9", "blocked"))

    def test_moves_outside_the_table_are_refused(self):
        task = {"id": "t9", **sh.blank(START)}
        sh.move(task, "working", START)
        sh.move(task, "review", START)
        sh.move(task, "done", START + 5)
        self.assertEqual((task["state"], task["closed_at"]), ("done", START + 5))
        with self.assertRaises(ValueError):
            sh.move(task, "working", START + 6)
        sh.move(task, "sent", START + 6)
        self.assertIsNone(task["closed_at"])
        self.assertEqual([text for _, text in task["log"]], ["working", "review", "done", "sent"])


class Sending(Base):
    def test_sending_to_an_agent_with_an_open_task_is_refused(self):
        self.ok("send", "alpha", "--as", "first", "do one thing")
        error = self.fails("send", "w1:p1", "do another")
        self.assertIn('already has task t1 "first"', error)
        self.assertIn("shepherd send t1", error)
        self.assertIn("--replace", error)
        self.assertEqual(list(self.tasks()), ["t1"])
        self.assertEqual(len(self.herdr.prompts), 1)

    def test_replace_cancels_the_old_task_on_record(self):
        self.ok("send", "alpha", "--as", "first", "do one thing")
        out = self.ok("send", "alpha", "--replace", "--as", "second", "do another")
        self.assertIn("replacing t1", out)
        self.assertEqual(list(self.tasks()), ["t2"])
        old = self.history()[0]
        self.assertEqual((old["id"], old["state"], old["reported"]), ("t1", "cancelled", True))
        self.assertEqual(old["log"][-1][1], "cancelled: replaced by t2")

    def test_more_work_goes_to_the_same_task(self):
        self.ok("send", "alpha", "--as", "x", "do it")
        self.status("w1:p1", "idle")
        self.later(600)
        self.ok("send", "t1", "the test still fails; fix it")
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["sent_at"], t["reported"]), ("working", START + 600, False))
        self.assertEqual(len(t["followups"]), 1)
        self.assertIn("the test still fails", t["followups"][0][1])
        self.assertEqual(self.herdr.prompts[-1][0], "w1:p1")

    def test_more_work_reopens_a_closed_task(self):
        self.ok("send", "alpha", "--as", "x", "do it")
        self.ok("close", "t1", "--result", "fixed")
        self.assertNotIn("t1", self.tasks())
        self.herdr.move("w1:p1", "w3:p1")
        self.herdr.agents["w3:p1"]["agent_status"] = "idle"
        self.ok("send", "t1", "one more thing")
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["pane"], t["result"]), ("working", "w3:p1", None))

    def test_more_work_for_a_gone_agent_is_refused(self):
        self.ok("send", "alpha", "do it")
        del self.herdr.agents["w1:p1"]
        self.assertIn("has no agent any more", self.fails("send", "t1", "more"))

    def test_a_failed_send_leaves_no_task(self):
        self.herdr.refuse = "agent_not_found"
        self.assertIn("couldn't send", self.fails("send", "alpha", "do it"))
        self.assertEqual(self.tasks(), {})

    def test_a_failed_follow_up_restores_the_task(self):
        self.ok("send", "alpha", "do it")
        self.status("w1:p1", "idle")
        before = self.tasks()["t1"]
        self.herdr.refuse = "server_error"
        self.fails("send", "t1", "more")
        self.assertEqual(self.tasks()["t1"], before)

    def test_a_prompt_that_starts_no_turn_stays_sent(self):
        self.herdr.starts = None
        self.assertIn("hasn't started a turn", self.ok("send", "alpha", "do it"))
        self.assertEqual(self.tasks()["t1"]["state"], "sent")
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "sent")


class Spawning(Base):
    """spawn starts an agent in a new tab, omp on the model it is given, then sends it work."""

    CATALOG = {sh.HAIKU, sh.SONNET, sh.OPUS, "anthropic/claude-haiku-4-5", "openrouter/deepseek/deepseek-r1:free"}

    def setUp(self):
        super().setUp()
        self.lookups = []  # the patterns looked up in omp's model catalog

        def omp_models(pattern):
            self.lookups.append(pattern)
            return {s for s in self.CATALOG if pattern in s}

        patcher = mock.patch.object(sh, "omp_models", omp_models)
        patcher.start()
        self.addCleanup(patcher.stop)

    def starts(self):
        """The arguments of each `herdr agent start`."""
        return [c for c in self.herdr.calls if c[:2] == ("agent", "start")]

    def test_a_short_name_starts_omp_on_its_model_and_the_task_keeps_it(self):
        out = self.ok("spawn", "gamma", "--model", "sonnet", "--as", "docs", "tidy", "the", "docs")
        self.assertIn('t1 "docs" (omp on sonnet, tab "one", w1:p11): working.', out)
        [start] = self.starts()
        self.assertEqual(start[-3:], ("--", "--model", sh.SONNET))
        self.assertEqual(self.tasks()["t1"]["model"], sh.SONNET)
        self.assertIn('t1 "docs" (omp on sonnet, tab "one", w1:p11): working for', self.ok("tasks"))
        self.assertIn(f"\n  model: {sh.SONNET}\n", self.ok("task", "t1"))

    def test_a_short_name_or_an_exact_id_takes_a_level(self):
        self.ok("spawn", "gamma", "--model", "Opus:high", "do it")
        self.ok("spawn", "delta", "--model", "anthropic/claude-haiku-4-5:low", "do that")
        self.ok("spawn", "omega", "--model", "openrouter/deepseek/deepseek-r1:free", "and that")
        self.assertEqual(
            [s[-1] for s in self.starts()],
            [f"{sh.OPUS}:high", "anthropic/claude-haiku-4-5:low", "openrouter/deepseek/deepseek-r1:free"],
        )
        out = self.ok("tasks")
        self.assertIn("(omp on opus:high, ", out)
        self.assertIn("(omp on claude-haiku-4-5:low, ", out)

    def test_without_a_model_spawn_starts_omp_as_before(self):
        self.ok("spawn", "gamma", "do it")
        [start] = self.starts()
        self.assertNotIn("--", start)
        self.assertEqual(self.lookups, [])
        self.assertIsNone(self.tasks()["t1"]["model"])
        self.assertIn('t1 "do it" (omp, tab "one", w1:p11)', self.ok("tasks"))
        self.assertNotIn("model:", self.ok("task", "t1"))

    def test_a_model_omp_lacks_is_refused_before_anything_starts(self):
        error = self.fails("spawn", "gamma", "--model", "anthropic/claude-nonesuch-9", "do it")
        self.assertIn("omp has no model anthropic/claude-nonesuch-9", error)
        self.assertEqual(self.herdr.calls, [])

    def test_a_bare_name_is_refused(self):
        error = self.fails("spawn", "gamma", "--model", "gpt", "do it")
        self.assertIn("--model takes haiku, sonnet, opus or an exact provider/id[:level], not 'gpt'", error)
        self.assertEqual((self.herdr.calls, self.lookups), ([], []))

    def test_a_model_is_for_omp_only(self):
        error = self.fails("spawn", "gamma", "--kind", "claude", "--model", "sonnet", "do it")
        self.assertIn("--model goes with omp agents only", error)
        self.assertEqual(self.herdr.calls, [])

    def test_send_refuses_a_model_in_a_line(self):
        self.ok("spawn", "gamma", "--model", "haiku", "do it")
        error = self.fails("send", "t1", "--model", "opus", "now the hard part")
        self.assertIn("an agent keeps the model it started on, so send can't change it", error)
        self.assertNotIn("\n", error)
        self.assertEqual(len(self.herdr.prompts), 1)

    def test_more_work_on_the_task_keeps_its_model(self):
        self.ok("spawn", "gamma", "--model", "haiku", "do it")
        self.ok("send", "t1", "and this")
        self.assertEqual(self.tasks()["t1"]["model"], sh.HAIKU)

    def test_spawn_waits_for_the_new_tab_to_reach_its_shell_prompt(self):
        self.herdr.busy = 3
        self.ok("spawn", "gamma", "do it")
        self.assertEqual(len(self.starts()), 4)
        self.assertEqual(self.tasks()["t1"]["state"], "working")

    def test_spawn_gives_up_on_a_shell_that_never_comes_up(self):
        self.herdr.busy = 1000
        error = self.fails("spawn", "gamma", "do it")
        self.assertIn("couldn't start omp in w1:p11", error)
        self.assertIn("agent_pane_busy", error)
        self.assertEqual(self.clock.now - START, sh.SHELL_WAIT)
        self.assertEqual(self.herdr.prompts, [])

    def test_records_from_before_models_still_load(self):
        self.ok("send", "alpha", "--as", "x", "do it")
        self.ok("send", "beta", "--as", "y", "do that")
        self.ok("close", "t2")
        state = json.loads((self.dir / "state.json").read_text())
        for t in state["tasks"]:
            del t["model"]
        (self.dir / "state.json").write_text(json.dumps(state))
        old = [{k: v for k, v in t.items() if k != "model"} for t in self.history()]
        (self.dir / "history.jsonl").write_text("".join(json.dumps(t) + "\n" for t in old))
        out = self.ok("tasks", "--all")
        self.assertIn('t1 "x" (omp, tab "one", w1:p1): working', out)
        self.assertIn('t2 "y" (omp, tab "one", w1:p2): done', out)
        self.assertNotIn("model:", self.ok("task", "t2"))
        self.assertIsNone(self.tasks()["t1"]["model"])


class Closing(Base):
    def test_close_takes_an_outcome_and_a_result(self):
        self.ok("send", "alpha", "do it")
        self.ok("close", "t1", "--failed", "--result", "the API is down")
        t = self.history()[0]
        self.assertEqual((t["state"], t["result"], t["reported"], t["closed_at"]), ("failed", "the API is down", True, START))
        self.assertIn("closed already", self.fails("close", "t1"))
        self.assertIn("no task t7", self.fails("close", "t7"))

    def test_reopen_puts_a_closed_task_up_for_review(self):
        self.ok("send", "alpha", "do it")
        self.ok("close", "t1")
        self.ok("reopen", "t1")
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["reported"], t["closed_at"]), ("review", False, None))
        self.assertIn("still open", self.fails("reopen", "t1"))

    def test_reopen_refuses_when_its_agent_has_moved_on(self):
        self.ok("send", "alpha", "do it")
        self.ok("close", "t1")
        self.ok("send", "alpha", "next")
        self.assertIn("another open task now, t2", self.fails("reopen", "t1"))

    def test_forget_cancels_tasks_and_drops_reminders(self):
        self.ok("send", "alpha", "do it")
        self.ok("remind", "30m", "look")
        out = self.ok("forget", "t1", "r2")
        self.assertIn("t1 cancelled", out)
        self.assertIn("r2 dropped", out)
        self.assertEqual(self.history()[0]["state"], "cancelled")
        self.assertIn("no open task, reminder or check t1", self.fails("forget", "t1"))

    def test_task_shows_the_whole_record(self):
        self.ok("send", "alpha", "--as", "x", "do the thing")
        self.status("w1:p1", "idle")
        out = self.ok("task", "t1")
        for text in ("do the thing", "Log:", "folder: /work", "checkout: /work, branch main"):
            self.assertIn(text, out)
        self.assertEqual(json.loads(self.ok("task", "t1", "--json"))["id"], "t1")
        self.ok("close", "t1")
        self.assertIn("do the thing", self.ok("task", "t1"))


class Framing(Base):
    def test_the_prompt_goes_out_between_a_header_and_a_footer(self):
        self.ok("send", "alpha", "--done-when", "the suite passes", "--budget", "30m", "--verify", "make test", "fix", "it")
        sent = self.herdr.prompts[0][1]
        self.assertTrue(sent.startswith("[shepherd] Task t1, budget 30m.\nDone when: the suite passes\n\nfix it\n\n"))
        self.assertIn('shepherd report t1 <type> "<text>"', sent)
        self.assertTrue(sent.endswith("End every turn with done, blocked or failed."))
        t = self.tasks()["t1"]
        self.assertEqual(
            (t["prompt"], t["budget"], t["done_when"], t["verify"], t["bare"]),
            (sent, 1800, "the suite passes", "make test", False),
        )

    def test_bare_goes_out_verbatim(self):
        self.ok("send", "alpha", "--bare", "do", "exactly", "this")
        self.assertEqual(self.herdr.prompts[0][1], "do exactly this")
        self.assertTrue(self.tasks()["t1"]["bare"])

    def test_more_work_gets_a_short_footer(self):
        self.ok("send", "alpha", "--done-when", "green", "do it")
        self.ok("send", "t1", "--budget", "10m", "and this")
        more = self.herdr.prompts[-1][1]
        self.assertTrue(more.startswith("[shepherd] More work on task t1, budget 10m.\nDone when: green\n\nand this"))
        self.assertIn("Report as before: shepherd report t1 ack|progress|blocked|done|failed", more)
        self.assertNotIn("ack       first", more)

    def test_a_bad_budget_is_refused_before_anything_goes_out(self):
        self.assertIn("--budget takes a duration", self.fails("send", "alpha", "--budget", "soon", "do it"))
        self.assertEqual(self.herdr.prompts, [])


class Reports(Base):
    def setUp(self):
        super().setUp()
        self.ok("send", "alpha", "--as", "x", "--done-when", "the suite passes", "fix it")

    def report(self, *argv, stdin=""):
        return self.ok("report", "t1", *argv, stdin=stdin)

    def test_an_ack_takes_a_task_out_of_sent_without_a_note(self):
        self.herdr.starts = None
        self.ok("send", "beta", "do it")
        self.later(5)
        self.assertIn("Noted on t2", self.ok("report", "t2", "ack", "plan:", "read, fix, test"))
        t = self.tasks()["t2"]
        self.assertEqual((t["state"], t["last_report_at"]), ("working", START + 5))
        self.assertEqual(t["reports"], [{"at": START + 5, "type": "ack", "text": "plan: read, fix, test"}])
        self.assertEqual(self.notes(), [])

    def test_progress_can_ask_for_quiet_until_it_lapses(self):
        self.report("progress", "--quiet-for", "20m", "running", "the", "suite")
        t = self.tasks()["t1"]
        self.assertEqual((t["quiet_until"], t["reports"][-1]["quiet_for"]), (START + 1200, 1200))
        self.assertEqual(t["reports"][-1]["text"], "running the suite")
        self.assertIn("quiet until", self.ok("tasks"))
        self.report("progress", "the suite passed")
        self.assertIsNone(self.tasks()["t1"]["quiet_until"])
        self.assertEqual(self.notes(), [])

    def test_blocked_notes_once_and_holds_through_the_turn_end(self):
        self.report("blocked", "Which DB? A or B. Default: A.")
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["blocked_by"]), ("blocked", "report"))
        [n] = self.notes()
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) is blocked and asks:\n    Which DB? A or B. Default: A.', n)
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "blocked")
        self.assertEqual((self.notes(), len(self.herdr.prompts)), ([], 1))

    def test_done_puts_it_up_for_review_once(self):
        self.later(60)
        self.report("done", "fixed in abc123; the suite passes (42 tests)")
        t = self.tasks()["t1"]
        self.assertEqual(
            (t["state"], t["state_at"], t["result"]),
            ("review", START + 60, "fixed in abc123; the suite passes (42 tests)"),
        )
        [n] = self.notes()
        self.assertIn("reports done; it is up for review.\nDone when: the suite passes\n    fixed in abc123", n)
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        self.assertEqual((self.notes(), len(self.herdr.prompts)), ([], 1))

    def test_failed_is_up_for_review_with_the_failure(self):
        self.report("failed", "the API needs a key I don't have")
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["result"]), ("review", "failed: the API needs a key I don't have"))
        self.assertIn("reports failed; it is up for review.", self.notes()[0])

    def test_text_can_come_on_stdin(self):
        self.report("done", stdin="summary\n- one\n- two\n")
        self.assertEqual(self.tasks()["t1"]["reports"][-1]["text"], "summary\n- one\n- two")

    def test_a_bad_report_says_how_to_report(self):
        for argv, says in [
            (("t9", "done", "x"), "no task t9;"),
            (("t1", "finished", "x"), "no report type 'finished';"),
            (("me", "done", "x"), "no task 'me';"),
        ]:
            error = self.fails("report", *argv)
            self.assertIn(says, error)
            self.assertIn("usage: shepherd report <task-id> ack|progress|blocked|done|failed", error)
            self.assertNotIn("\n", error)
        self.assertIn("say what happened", self.fails("report", "t1", "done"))
        self.assertIn("goes with progress", self.fails("report", "t1", "done", "--quiet-for", "5m", "x"))
        self.assertEqual(self.tasks()["t1"]["reports"], [])

    def test_a_report_on_a_closed_task_is_kept_but_changes_nothing(self):
        self.ok("close", "t1", "--result", "done by hand")
        self.assertIn("is closed (done)", self.report("failed", "couldn't finish"))
        self.assertNotIn("t1", self.tasks())
        last = self.history()[-1]
        self.assertEqual((last["state"], last["result"]), ("done", "done by hand"))
        self.assertEqual(last["reports"][-1]["text"], "couldn't finish")
        self.assertEqual(self.notes(), [])
        self.assertIn("couldn't finish", self.ok("task", "t1"))

    def test_long_reports_are_cut_short_in_notes(self):
        self.report("done", "x" * 5000)
        [n] = self.notes()
        self.assertLess(len(n), sh.NOTE_CHARS + 400)
        self.assertIn("`shepherd task t1` has all of it", n)
        self.assertEqual(len(self.tasks()["t1"]["reports"][-1]["text"]), sh.REPORT_CHARS)

    def test_a_task_keeps_its_latest_reports(self):
        for i in range(sh.KEEP_REPORTS + 2):
            self.report("progress", f"step {i}")
        texts = [r["text"] for r in self.tasks()["t1"]["reports"]]
        self.assertEqual((len(texts), texts[0]), (sh.KEEP_REPORTS, "step 2"))


class Nudging(Base):
    def test_a_turn_ended_without_a_report_gets_one_nudge(self):
        self.ok("send", "alpha", "--as", "x", "fix it")
        self.status("w1:p1", "idle")
        self.assertEqual(self.herdr.prompts[-1], ("w1:p1", sh.NUDGE.format(id="t1")))
        self.assertIn("shepherd report t1 done|blocked|failed", self.herdr.prompts[-1][1])
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["nudged_at"]), ("sent", START))
        self.assertEqual(self.notes(), [])
        self.assertIn("(asked to report)", self.ok("tasks"))
        self.status("w1:p1", "working")
        self.assertEqual(self.tasks()["t1"]["state"], "working")
        self.status("w1:p1", "idle")
        self.assertEqual(len(self.herdr.prompts), 2)  # the prompt and one nudge
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        [n] = self.notes()
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) ended its turn without reporting again, though asked to', n)

    def test_a_report_after_the_nudge_has_the_last_word(self):
        self.ok("send", "alpha", "fix it")
        self.status("w1:p1", "idle")
        self.status("w1:p1", "working")
        self.ok("report", "t1", "done", "fixed")
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        self.assertEqual(len(self.notes()), 1)
        self.assertEqual(len(self.herdr.prompts), 2)

    def test_more_work_earns_another_nudge(self):
        self.ok("send", "alpha", "fix it")
        self.status("w1:p1", "idle")
        self.status("w1:p1", "working")
        self.status("w1:p1", "idle")
        self.ok("send", "t1", "one more thing")
        self.status("w1:p1", "idle")
        self.assertEqual(self.herdr.prompts[-1][1], sh.NUDGE.format(id="t1"))
        self.assertEqual(len(self.herdr.prompts), 4)

    def test_a_bare_task_is_never_nudged(self):
        self.ok("send", "alpha", "--bare", "fix it")
        self.status("w1:p1", "idle")
        self.assertEqual(len(self.herdr.prompts), 1)
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        self.assertIn("finished its turn; it is up for review", self.notes()[0])

    def test_an_agent_that_cant_be_prompted_is_noted_at_once(self):
        self.ok("send", "alpha", "fix it")
        self.herdr.refuse = "agent_prompt_unsupported"
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        [n] = self.notes()
        self.assertIn("ended its turn without reporting, and couldn't be asked to", n)


class Watching(Base):
    """A tick's notes on open tasks: each goes out once, until what set it off clears."""

    def setUp(self):
        super().setUp()
        self.frames = 0

    def send(self, *argv):
        self.ok("send", "alpha", "--as", "x", *argv, "fix it")
        self.notes()

    def tick(self, after):
        """A tick, this many seconds on: the notes it left."""
        self.later(after)
        self.ok("tick")
        return self.notes()

    def busy(self, seconds, every=300):
        """Ticks every few minutes while the agent's screen keeps changing: their notes."""
        notes = []
        for _ in range(seconds // every):
            self.frames += 1
            self.herdr.screens["w1:p1"] = "editing" + "." * self.frames
            notes += self.tick(every)
        return notes

    def test_a_tick_takes_one_snapshot_and_reads_only_working_screens(self):
        self.tick(30)
        self.assertEqual(self.herdr.calls, [])  # nothing open: herdr is left alone
        self.send()
        self.ok("send", "beta", "--bare", "look")
        self.status("w1:p2", "idle")  # up for review
        self.herdr.add("w1:p3")
        self.herdr.starts = None
        self.ok("send", "w1:p3", "do it")  # sent, not taken up
        self.herdr.calls.clear()
        self.tick(30)
        self.assertEqual([c[:2] for c in self.herdr.calls].count(("api", "snapshot")), 1)
        self.assertEqual([c[2] for c in self.herdr.calls if c[:2] == ("agent", "read")], ["w1:p1"])

    def test_a_prompt_that_isnt_taken_up_is_noted_once(self):
        self.herdr.starts = None
        self.send()
        self.assertEqual(self.tick(30), [])
        [n] = self.tick(31)
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) hasn\'t taken up its prompt after 1m; it may not have landed.', n)
        self.assertEqual(self.tick(30), [])
        self.ok("send", "t1", "try again")
        self.assertEqual(self.tick(30), [])
        self.assertEqual(len(self.tick(31)), 1)

    def test_a_nudge_that_isnt_taken_up_puts_the_task_up_for_review(self):
        self.send()
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t1"]["state"], "sent")
        self.assertEqual(self.tick(30), [])
        [n] = self.tick(31)
        self.assertIn("ended its turn without reporting, and hasn't taken up the request to report; it is up for review.", n)
        self.assertEqual((self.tasks()["t1"]["state"], len(self.herdr.prompts)), ("review", 2))

    def test_a_screen_that_stops_changing_is_stalled_once_until_it_moves(self):
        self.send()
        self.herdr.screens["w1:p1"] = "compiling the parser"
        self.assertEqual(self.tick(30), [])
        self.assertEqual(self.tick(sh.STALL_AFTER - 30), [])
        [n] = self.tick(30)
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) looks stalled: working, but its screen hasn\'t changed in 10m.', n)
        self.assertIn("working for 10m, stalled", self.ok("tasks"))
        self.assertEqual(self.tick(30), [])
        self.herdr.screens["w1:p1"] = "compiling the lexer"
        self.assertEqual(self.tick(30), [])
        self.assertFalse(self.tasks()["t1"]["stalled"])
        self.assertEqual(len(self.tick(sh.STALL_AFTER)), 1)

    def test_spinners_and_counters_alone_dont_count_as_change(self):
        self.send()
        self.herdr.screens["w1:p1"] = "⠋ running tests (12s)"
        self.tick(30)
        self.herdr.screens["w1:p1"] = "⠙ running tests (9m 42s)"
        self.assertIn("looks stalled", self.tick(sh.STALL_AFTER)[0])

    def test_quiet_for_holds_off_the_stall_note_until_it_lapses(self):
        self.send()
        self.herdr.screens["w1:p1"] = "running the suite"
        self.tick(30)
        self.ok("report", "t1", "progress", "--quiet-for", "30m", "running the suite")
        self.assertEqual(self.tick(sh.STALL_AFTER), [])
        self.assertEqual(self.tick(30 * 60 - sh.STALL_AFTER - 30), [])
        self.assertFalse(self.tasks()["t1"]["stalled"])
        [n] = self.tick(60)
        self.assertIn("looks stalled: working, but its screen hasn't changed in 30m.", n)

    def test_working_on_without_a_report_is_noted_once_until_it_reports(self):
        self.send("--budget", "3h")
        self.assertEqual(self.busy(sh.LOOP_AFTER - 300), [])
        [n] = self.busy(300)
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) has worked 20m without reporting, its screen still changing', n)
        self.assertEqual(self.busy(600), [])
        self.ok("report", "t1", "progress", "half the tests pass")
        self.assertEqual(self.busy(sh.LOOP_AFTER - 300), [])
        self.assertEqual(len(self.busy(300)), 1)

    def test_running_over_budget_is_noted_once_per_prompt(self):
        self.send("--budget", "30m")
        over = lambda notes: [n for n in notes if "budget" in n]
        self.assertEqual(over(self.busy(25 * 60)), [])
        [n] = over(self.busy(5 * 60))
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) is over its 30m budget: sent 30m ago, still working.', n)
        self.assertEqual(over(self.busy(30 * 60)), [])
        self.ok("send", "t1", "--budget", "10m", "now the docs")
        self.assertEqual(len(over(self.busy(10 * 60))), 1)

    def test_a_long_block_is_noted_again_once(self):
        self.send()
        self.status("w1:p1", "blocked")
        self.notes()
        self.assertEqual(self.tick(sh.BLOCKED_AGAIN - 30), [])
        [n] = self.tick(30)
        self.assertIn("is still blocked, 15m on: it is waiting on an approval or a question in its pane.", n)
        self.assertEqual(self.tick(600), [])
        self.status("w1:p1", "working")
        self.status("w1:p1", "blocked")
        self.notes()
        self.assertEqual(len(self.tick(sh.BLOCKED_AGAIN)), 1)

    def test_a_question_left_unanswered_is_asked_again(self):
        self.send()
        self.ok("report", "t1", "blocked", "Which DB? A or B. Default: A.")
        self.status("w1:p1", "idle")
        self.notes()
        [n] = self.tick(sh.BLOCKED_AGAIN)
        self.assertIn("is still blocked, 15m on: it asked:\n    Which DB? A or B. Default: A.", n)

    def test_an_outcome_left_unchecked_is_noted_again_once(self):
        self.send()
        self.ok("report", "t1", "done", "fixed")
        self.status("w1:p1", "idle")
        self.notes()
        self.assertEqual(self.tick(sh.REVIEW_AGAIN - 30), [])
        [n] = self.tick(30)
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) has been up for review for 30m; its outcome is still to check.', n)
        self.assertEqual(self.tick(600), [])
        self.ok("send", "t1", "one more thing")
        self.ok("report", "t1", "done", "that too")
        self.status("w1:p1", "idle")
        self.notes()
        self.assertEqual(len(self.tick(sh.REVIEW_AGAIN)), 1)

    def test_a_task_that_failed_by_itself_is_noted_again_until_closed(self):
        self.send()
        self.event("pane_closed", "w1:p1")
        self.notes()
        [n] = self.tick(sh.REVIEW_AGAIN)
        self.assertIn("failed 30m ago (its pane was closed) and you haven't closed it yet: `shepherd close t1`", n)
        self.assertEqual(self.tick(600), [])
        self.assertIn("Closed", self.ok("close", "t1"))
        self.assertEqual(self.history()[-1]["state"], "failed")

    def test_a_tick_without_herdr_still_notes_what_needs_no_herdr(self):
        self.send()
        self.ok("report", "t1", "done", "fixed")
        self.notes()
        self.herdr.down = True
        [n] = self.tick(sh.REVIEW_AGAIN)
        self.assertIn("up for review for 30m", n)


class Reconciling(Base):
    """A tick brings a task in line with herdr when a hook missed an event: once herdr has
    shown the same on two ticks, so a hook close behind still has its say."""

    def tick(self):
        self.later(30)
        self.ok("tick")

    def test_a_missed_turn_end_puts_a_working_task_up_for_review(self):
        self.ok("send", "alpha", "--as", "x", "fix it")
        self.herdr.agents["w1:p1"]["agent_status"] = "idle"  # and no hook ran
        self.tick()
        self.assertEqual((self.tasks()["t1"]["state"], self.notes()), ("working", []))
        self.tick()
        self.assertEqual(self.tasks()["t1"]["state"], "review")
        [n] = self.notes()
        self.assertIn('t1 "x" (omp, tab "one", w1:p1) ended its turn without reporting; it is up for review.', n)
        self.assertEqual(len(self.herdr.prompts), 1)  # a tick never prompts
        self.assertIn("repaired by a tick: herdr showed idle", self.ok("task", "t1"))
        self.tick()
        self.assertEqual(self.notes(), [])

    def test_a_missed_exit_fails_a_working_task(self):
        self.ok("send", "alpha", "--as", "x", "fix it")
        self.herdr.agents["w1:p1"]["agent"] = None  # its agent exited; its shell stays
        self.tick()
        self.tick()
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["gone"]), ("failed", "its agent is no longer running"))
        [n] = self.notes()
        self.assertIn("is gone: its agent is no longer running. It is marked failed", n)

    def test_another_kind_of_agent_in_its_pane_fails_the_task(self):
        self.ok("send", "alpha", "fix it")
        self.herdr.agents["w1:p1"]["agent"] = "claude"
        self.tick()
        self.tick()
        self.assertEqual(self.tasks()["t1"]["gone"], "its agent is no longer running")

    def test_a_missed_pane_close_fails_a_working_task(self):
        self.ok("send", "alpha", "fix it")
        del self.herdr.agents["w1:p1"]
        self.tick()
        self.tick()
        t = self.tasks()["t1"]
        self.assertEqual((t["state"], t["gone"]), ("failed", "its pane is gone"))
        self.assertEqual(len(self.notes()), 1)

    def test_a_missed_block_is_noted(self):
        self.ok("send", "alpha", "fix it")
        self.herdr.agents["w1:p1"]["agent_status"] = "blocked"
        self.tick()
        self.tick()
        self.assertEqual(self.tasks()["t1"]["state"], "blocked")
        self.assertIn("is blocked: it is waiting on an approval or a question.", self.notes()[0])

    def test_a_missed_start_moves_a_sent_task_to_working_quietly(self):
        self.herdr.starts = None
        self.ok("send", "alpha", "fix it")
        self.herdr.agents["w1:p1"]["agent_status"] = "working"
        self.tick()
        self.tick()
        self.assertEqual(self.tasks()["t1"]["state"], "working")
        self.assertEqual(self.notes(), [])

    def test_a_moved_pane_is_followed_by_its_terminal(self):
        self.ok("send", "alpha", "fix it")
        self.herdr.move("w1:p1", "w2:p9")
        self.tick()
        t = self.tasks()["t1"]
        self.assertEqual((t["pane"], t["state"]), ("w2:p9", "working"))
        self.assertEqual(self.notes(), [])

    def test_a_hook_close_behind_the_tick_still_nudges(self):
        self.ok("send", "alpha", "fix it")
        self.herdr.agents["w1:p1"]["agent_status"] = "idle"
        self.tick()
        self.status("w1:p1", "idle")  # the hook arrives
        self.tick()
        self.assertEqual((self.tasks()["t1"]["state"], len(self.herdr.prompts)), ("sent", 2))
        self.assertEqual(self.notes(), [])


class OldState(Base):
    """A state file written before the ledger keeps working."""

    OLD = {
        "tasks": [
            {"id": "t26", "label": "notes", "pane": "w1:p1", "terminal": "term-w1:p1", "agent": "omp", "tab": "1", "state": "working", "since": START - 900},
            {"id": "t28", "label": "backup", "pane": "w1:p2", "terminal": "term-w1:p2", "agent": "omp", "tab": "b", "state": "sent", "since": START - 60},
        ],
        "reminders": [{"id": "r29", "due": START + 300, "text": "look"}],
        "checks": [],
        "seq": 30,
    }

    def setUp(self):
        super().setUp()
        (self.dir / "state.json").write_text(json.dumps(self.OLD))

    def test_old_tasks_load_as_bare_tasks_without_a_budget(self):
        out = self.ok("tasks")
        self.assertIn('t26 "notes" (omp, tab "1", w1:p1): working for 15m', out)
        self.assertIn("r29 reminder", out)
        t = self.tasks()["t26"]
        self.assertEqual((t["sent_at"], t["bare"], t["budget"], t["status"]), (START - 900, True, None, "working"))
        self.assertNotIn("since", t)

    def test_old_tasks_follow_their_agents(self):
        self.status("w1:p1", "idle")
        self.assertEqual(self.tasks()["t26"]["state"], "review")
        self.assertIn("finished its turn", self.notes()[0])
        self.event("pane_closed", "w1:p2")
        self.assertEqual(self.tasks()["t28"]["state"], "failed")

    def test_ids_carry_on_from_the_old_sequence(self):
        self.herdr.add("w1:p3")
        self.ok("send", "w1:p3", "do it")
        self.assertIn("t31", self.tasks())

    def test_more_work_on_an_old_task_explains_reports_in_full(self):
        self.ok("send", "t26", "one more thing")
        sent = self.herdr.prompts[-1][1]
        self.assertIn("More work on task t26, budget 45m", sent)
        self.assertIn("ack       first", sent)
        self.assertFalse(self.tasks()["t26"]["bare"])

    def test_a_tick_takes_old_tasks_in_hand(self):
        self.later(30)
        self.ok("tick")
        [n] = self.notes()
        self.assertIn('t28 "backup" (omp, tab "b", w1:p2) hasn\'t taken up its prompt after 1m', n)
        self.later(30)
        self.ok("tick")
        [n] = self.notes()
        self.assertIn('t26 "notes" (omp, tab "1", w1:p1) finished its turn; it is up for review.', n)


if __name__ == "__main__":
    unittest.main()
