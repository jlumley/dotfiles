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


class FakeHerdr:
    """The herdr CLI calls shepherd makes, answered from a few agents in memory."""

    def __init__(self):
        self.agents = {}  # pane id -> agent record
        self.prompts = []  # (pane, text) of every prompt submitted
        self.screens = {}  # pane id -> what `agent read` shows
        self.reads = 0
        self.starts = "working"  # what a prompted agent turns to; None: it doesn't start
        self.refuse = None  # an error code for the next prompt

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
        if args[:2] == ("api", "snapshot"):
            agents = [dict(a) for a in self.agents.values() if a["agent"]]
            panes = [dict(a) for a in self.agents.values()]
            return {"snapshot": {"agents": agents, "panes": panes, "tabs": [{"tab_id": "w1:t1", "label": "one"}]}}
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
        self.ok("send", "alpha", "--as", "x", "do it")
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
        self.ok("send", "alpha", "do it")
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
        with self.assertRaises(ValueError):
            sh.move(task, "working", START)
        sh.move(task, "done", START + 5)
        self.assertEqual((task["state"], task["closed_at"]), ("done", START + 5))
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


if __name__ == "__main__":
    unittest.main()
