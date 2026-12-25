"""The work loop, against a stand-in client, as spec/test/worker.test.ts has it; with waits a thousandth as long."""

from __future__ import annotations

import logging
import sys
import threading
import time
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from todospace import GiveBack, GivenTask, NoAnswer, Outcome, TodospaceError, worker
from todospace._operations import Calls

# Not todospace.worker, which is the function.
MODULE = sys.modules["todospace.worker"]
LEASE = {"id": "ls_1", "fence": 3, "expires_at": "2026-12-22T00:10:00Z", "heartbeat_every_s": 0.05}
NOTHING = {"outcome": "try_again_later", "retry_after_s": 0.007, "reason": "no_ready_work"}
DONE = {"outcome": "done", "task": "tsk_1"}


def gives(title: str) -> dict[str, Any]:
    return {"outcome": "task", "lease": LEASE, "task": {"id": "tsk_1", "title": title}, "resumed": False}


def refused(status: int, code: str) -> TodospaceError:
    return TodospaceError(status, {"code": code, "message": code})


class StandIn(Calls):
    """Answers each operation from its list, repeating the last; an exception is raised."""

    def __init__(self, **answers: list[Any]) -> None:
        self.answers: dict[str, list[Any]] = {"heartbeat": [LEASE], "release": [{}], **answers}
        self.sent: list[tuple[str, dict[str, Any], str | None]] = []

    def send(self, name: str, input: dict[str, Any], *, dry_run: bool = False, idempotency_key: str | None = None) -> Any:
        self.sent.append((name, input, idempotency_key))
        answers = self.answers[name]
        answer = answers.pop(0) if len(answers) > 1 else answers[0]
        if isinstance(answer, BaseException):
            raise answer
        return answer

    def of(self, name: str) -> list[dict[str, Any]]:
        return [given for n, given, _ in self.sent if n == name]


def done(_task: GivenTask, _lost: threading.Event) -> Outcome:
    return {"outcome": "done"}


REPORT = {"organization": "org_1", "lease": "ls_1", "fence": 3, "effort_h": 0.0}


class AWorker(unittest.TestCase):
    def setUp(self) -> None:
        logging.getLogger("todospace").setLevel(logging.CRITICAL)
        patched = mock.patch.object(MODULE, "RETRY_AFTER_S", 0.03)
        patched.start()
        self.addCleanup(patched.stop)
        self.addCleanup(self.assert_no_heartbeats)

    def assert_no_heartbeats(self) -> None:
        for thread in threading.enumerate():
            if thread.name == "todospace-heartbeat":
                thread.join(1)
                self.assertFalse(thread.is_alive())

    def test_asks_does_the_task_and_reports_it_until_stopped(self) -> None:
        stop = threading.Event()
        client = StandIn(ask_for_work=[gives("a"), gives("b")], report_done=[DONE])

        def work(task: GivenTask, _lost: threading.Event) -> Outcome:
            time.sleep(0.12)
            if task["title"] == "b":
                stop.set()
                return {"outcome": "done", "notes": "did b", "effort_h": 2}
            return {"outcome": "done", "notes": "did a"}

        self.assertTrue(worker(client, "org_1", work, ask={"queues": ["docs"]}, stop=stop))
        self.assertEqual(client.of("ask_for_work"), [{"organization": "org_1", "queues": ["docs"], "wait_s": 25}] * 2)
        self.assertEqual(client.of("report_done"), [{**REPORT, "outcome": "done", "notes": "did a"}, {**REPORT, "outcome": "done", "notes": "did b", "effort_h": 2}])
        self.assertIn(len(client.of("heartbeat")), range(2, 6))

    def test_keeps_a_lease_at_the_pace_the_last_heartbeat_set(self) -> None:
        client = StandIn(ask_for_work=[gives("a")], heartbeat=[{**LEASE, "heartbeat_every_s": 60}], report_done=[DONE])

        def work(task: GivenTask, lost: threading.Event) -> Outcome:
            time.sleep(0.2)
            return done(task, lost)

        worker(client, "org_1", work, once=True)
        self.assertEqual(len(client.of("heartbeat")), 1)

    def test_tells_the_work_its_lease_is_lost_and_reports_nothing_of_it(self) -> None:
        client = StandIn(ask_for_work=[gives("a")], heartbeat=[refused(503, "unavailable"), refused(409, "lease_lost")])

        def work(_task: GivenTask, lost: threading.Event) -> Outcome:
            self.assertTrue(lost.wait(5))
            return {"outcome": "done"}

        self.assertFalse(worker(client, "org_1", work, once=True))
        self.assertEqual([name for name, _, _ in client.sent], ["ask_for_work", "heartbeat", "heartbeat"])

    def test_reports_a_task_whose_work_raises_as_failed(self) -> None:
        client = StandIn(ask_for_work=[gives("a")], report_done=[{"outcome": "failed"}])

        def work(_task: GivenTask, _lost: threading.Event) -> Outcome:
            raise ValueError("x" * 30_000)

        self.assertFalse(worker(client, "org_1", work, once=True))
        self.assertEqual(client.of("report_done"), [{**REPORT, "outcome": "failed", "failure": {"class": "other", "detail": "x" * 20_000}}])

    def test_gives_back_a_task_stopped_in_the_middle(self) -> None:
        stop = threading.Event()
        client = StandIn(ask_for_work=[gives("a")])

        def work(_task: GivenTask, _lost: threading.Event) -> Outcome:
            stop.set()
            raise RuntimeError("interrupted")

        worker(client, "org_1", work, stop=stop)
        self.assertEqual(client.of("release"), [{"organization": "org_1", "lease": "ls_1", "fence": 3, "reason": "interrupted"}])

    def test_gives_back_the_task_when_interrupted_from_the_keyboard(self) -> None:
        client = StandIn(ask_for_work=[gives("a")])

        def work(_task: GivenTask, _lost: threading.Event) -> Outcome:
            raise KeyboardInterrupt

        with self.assertRaises(KeyboardInterrupt):
            worker(client, "org_1", work)
        self.assertEqual([given["reason"] for given in client.of("release")], ["the worker was stopped"])

    def test_does_not_start_on_what_came_once_it_was_stopped(self) -> None:
        stop = threading.Event()
        client = StandIn(ask_for_work=[gives("a")])
        ask = client.send

        def stopping(name: str, input: dict[str, Any], **more: Any) -> Any:
            stop.set()
            return ask(name, input, **more)

        with mock.patch.object(client, "send", stopping):
            self.assertTrue(worker(client, "org_1", done, stop=stop))
        self.assertEqual([name for name, _, _ in client.sent], ["ask_for_work", "release"])

    def test_stops_when_told_it_cannot_work(self) -> None:
        client = StandIn(ask_for_work=[gives("a")])
        self.assertFalse(worker(client, "org_1", lambda *_: GiveBack("no compiler", stop=True)))
        self.assertEqual([name for name, _, _ in client.sent], ["ask_for_work", "release"])

    def test_reports_finished_work_once_the_instance_is_back_with_one_key(self) -> None:
        waits = TodospaceError(403, {"code": "step_up_required", "reason": "approval_pending"})
        client = StandIn(ask_for_work=[gives("a")], report_done=[refused(503, "unavailable"), NoAnswer("gone"), waits, DONE])
        self.assertTrue(worker(client, "org_1", done, once=True))
        keys = [key for name, _, key in client.sent if name == "report_done"]
        self.assertEqual((len(keys), len(set(keys))), (4, 1))
        self.assertIsNotNone(keys[0])

    def test_stops_trying_to_report_once_its_lease_must_have_lapsed(self) -> None:
        down = refused(503, "unavailable")
        client = StandIn(ask_for_work=[gives("a")], heartbeat=[down], report_done=[down])
        began = time.time()
        self.assertFalse(worker(client, "org_1", done, once=True))
        self.assertGreaterEqual(time.time() - began, 0.15)

    def test_a_report_refused_or_that_cannot_be_sent_is_reported_failed(self) -> None:
        for refusal in (refused(422, "validation_failed"), TypeError("not JSON")):
            client = StandIn(ask_for_work=[gives("a")], report_done=[refusal, {"outcome": "failed"}])
            self.assertFalse(worker(client, "org_1", done, once=True))
            first, second = client.of("report_done")
            self.assertEqual((first["outcome"], second["outcome"], second["failure"]["detail"]), ("done", "failed", f"the report (done) was refused: {refusal}"))

    def test_work_that_answers_with_nothing_has_failed(self) -> None:
        client = StandIn(ask_for_work=[gives("a")], report_done=[{"outcome": "failed"}])
        nothing: Any = None
        self.assertFalse(worker(client, "org_1", lambda *_: nothing, once=True))
        self.assertIn("the report (NoneType) was refused", client.of("report_done")[0]["failure"]["detail"])

    def test_waits_as_told_unless_the_ask_itself_waited(self) -> None:
        stop = threading.Event()
        client = StandIn(ask_for_work=[NOTHING, {**NOTHING, "reason": "no_matching_capability"}, {**NOTHING, "reason": "rate_limited", "retry_after_s": 60}])
        threading.Timer(0.1, stop.set).start()
        self.assertTrue(worker(client, "org_1", done, stop=stop))
        self.assertEqual(len(client.of("ask_for_work")), 3)

    def test_raises_what_an_ask_is_refused_with_and_outlasts_an_outage(self) -> None:
        with self.assertRaises(TodospaceError):
            worker(StandIn(ask_for_work=[refused(403, "not_a_member")]), "org_1", done)
        with self.assertRaises(NoAnswer):
            worker(StandIn(ask_for_work=[NoAnswer("wrong address")]), "org_1", done)
        with self.assertRaises(TodospaceError):
            worker(StandIn(ask_for_work=[NOTHING, NoAnswer("gone"), refused(403, "not_a_member")]), "org_1", done)


if __name__ == "__main__":
    unittest.main()
