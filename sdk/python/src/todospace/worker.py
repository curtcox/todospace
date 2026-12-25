"""The work loop: ask for a task, do it while its lease is kept alive, report what happened, and ask again.

It does what spec/src/worker.ts does. What it says as it goes is in the log named todospace.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal, NotRequired, TypeAlias, TypedDict, cast

from ._operations import BEATS_PER_LEASE, LONGEST_NOTES, LONGEST_REASON, MAX_WAIT_S, RETRY_AFTER_S, AskForWorkReplyTask, AskForWorkReplyTaskTask, AskStatus, Calls, LeaseGrant, Outcome, OutcomeFailed
from .client import NoAnswer, TodospaceError, is_lease_lost, is_passing
from .wake import CannotListen, Sleep

log = logging.getLogger("todospace")

GivenTask: TypeAlias = AskForWorkReplyTaskTask
_Then: TypeAlias = Literal["ask", "wait", "stop"]

WORKER_STOPPED = "the worker was stopped"
# What an ask waits to change: work that is ready, and that the worker can do.
_WAITED_FOR = ("no_ready_work", "no_matching_capability")


@dataclass(frozen=True)
class GiveBack:
    """For a task that was not worked on to its end: it is open again at once, for someone else. stop: ask for no more either."""

    reason: str
    stop: bool = False


# Does one task. The event is set if the lease is lost, when the task may be someone else's: stop, for nothing
# more will be reported. Raising reports the task failed, or gives it back if the worker was told to stop.
Work: TypeAlias = Callable[[GivenTask, threading.Event], Outcome | GiveBack]


class Ask(TypedDict):
    """What to ask with, beside the organization."""

    queues: NotRequired[list[str]]
    status: NotRequired[AskStatus]
    wait_s: NotRequired[int]


class _Keeping:
    """Keeps a lease alive until stopped, at the pace each answer sets: an edited estimate or a new lease policy changes it."""

    def __init__(self, client: Calls, organization: str, lease: LeaseGrant) -> None:
        self.lost = threading.Event()
        self._stopped = threading.Event()
        self._client = client
        self._organization = organization
        self._lease = lease
        self._every_s: float = lease["heartbeat_every_s"]
        self._answered = time.time()
        threading.Thread(target=self._beat, name="todospace-heartbeat", daemon=True).start()

    def stop(self) -> None:
        self._stopped.set()

    def lapsed(self) -> bool:
        """Whether the lease must have lapsed: no heartbeat was answered for as long as it lasts, by this computer's clock."""
        return time.time() - self._answered >= self._every_s * BEATS_PER_LEASE

    def _beat(self) -> None:
        due = time.time() + self._every_s
        while not self._stopped.wait(max(0.0, due - time.time())):
            sent = time.time()
            try:
                lease = self._client.heartbeat(organization=self._organization, lease=self._lease["id"], fence=self._lease["fence"])
                self._answered = sent
                self._every_s = lease["heartbeat_every_s"]
            except Exception as e:  # noqa: BLE001 -- whatever went wrong, the next beat may do
                if self._stopped.is_set():
                    return
                log.warning("heartbeat failed: %s", e)
                if is_lease_lost(e):
                    self.lost.set()
                    return
            due = sent + self._every_s


def _failed_with(detail: str) -> OutcomeFailed:
    return {"outcome": "failed", "failure": {"class": "other", "detail": detail[:LONGEST_NOTES]}}


class _Worker:
    def __init__(self, client: Calls, organization: str, work: Work, stop: threading.Event) -> None:
        self.client = client
        self.organization = organization
        self.work = work
        self.stop = stop

    def give_back(self, given: AskForWorkReplyTask, reason: str) -> None:
        lease, task = given["lease"], given["task"]
        try:
            self.client.release(organization=self.organization, lease=lease["id"], fence=lease["fence"], reason=reason[:LONGEST_REASON])
            log.info("gave back %s: %s", task["id"], reason)
        except (TodospaceError, NoAnswer) as e:
            log.warning("could not give back %s: %s", task["id"], e)

    def deliver(self, given: AskForWorkReplyTask, outcome: dict[str, Any], keeping: _Keeping) -> str:
        """Report what became of a task. While no answer comes, try again for as long as the lease may last: the work is
        finished, and dropping it would have it done again. The key is the same each time, so a report whose answer was
        lost is not made twice."""
        lease, task = given["lease"], given["task"]
        report: dict[str, Any] = {**outcome, "organization": self.organization, "lease": lease["id"], "fence": lease["fence"]}
        key = str(uuid.uuid4())
        while True:
            try:
                reply = self.client.send("report_done", report, idempotency_key=key)
                log.info("reported %s %s", task["id"], reply["outcome"])
                return str(reply["outcome"])
            except (TodospaceError, NoAnswer) as e:
                if not is_passing(e) or keeping.lapsed():
                    raise
                log.warning("could not report %s yet: %s", task["id"], e)
            time.sleep(RETRY_AFTER_S)

    def work_on(self, given: AskForWorkReplyTask) -> tuple[bool, _Then]:
        """Do one leased task, to its report or its return."""
        keeping = _Keeping(self.client, self.organization, given["lease"])
        try:
            return self._work_and_report(given, keeping)
        finally:
            keeping.stop()

    def _work_and_report(self, given: AskForWorkReplyTask, keeping: _Keeping) -> tuple[bool, _Then]:
        task = given["task"]
        log.info("started %s: %s", task["id"], task["title"])
        started = time.time()
        result: Outcome | GiveBack
        try:
            result = self.work(task, keeping.lost)
        except Exception as e:  # noqa: BLE001 -- whatever the work raises is why it failed
            why = str(e) or type(e).__name__
            result = GiveBack(why) if self.stop.is_set() else _failed_with(why)
        except BaseException:
            # Such as Ctrl-C: whoever works next need not wait for the lease to end.
            if not keeping.lost.is_set():
                self.give_back(given, WORKER_STOPPED)
            raise
        if keeping.lost.is_set():
            log.warning("lost the lease on %s", task["id"])
            return False, "ask"
        if isinstance(result, GiveBack):
            self.give_back(given, result.reason)
            # It is ready again now: asking at once would only bring it back.
            return False, "stop" if result.stop else "wait"
        spent: dict[str, Any] = {"effort_h": round((time.time() - started) / 3600, 3)}
        try:
            try:
                return self.deliver(given, {**spent, **cast("dict[str, Any]", result)}, keeping) != "failed", "ask"
            except Exception as e:
                if is_passing(e) or is_lease_lost(e):
                    raise
                # Refused as it stands, or not to be sent at all. The next ask would bring the task back, to be done again
                # and refused again, so it has failed: that is kept, and the task waits before anyone tries it.
                log.warning("the report of %s was refused: %s", task["id"], e)
                said = result.get("outcome") if isinstance(result, dict) else type(result).__name__
                self.deliver(given, {**spent, **cast("dict[str, Any]", _failed_with(f"the report ({said}) was refused: {e}"))}, keeping)
                return False, "ask"
        except (TodospaceError, NoAnswer) as e:
            log.warning("could not report %s: %s", task["id"], e)
            # Still held, perhaps, and then the next ask brings it back: not at once.
            return False, "ask" if is_lease_lost(e) else "wait"


def worker(client: Calls, organization: str, work: Work, *, ask: Ask | None = None, once: bool = False, stop: threading.Event | None = None, sleep: Sleep | None = None) -> bool:
    """Work until told to stop, one task at a time.

    After an outage it asks again; it raises what an ask was refused with, or why the first one got no answer, since a
    wrong address is likelier than an outage. ask: which queues to ask, and what this worker can do. once: do at most one
    task. stop: set it to stop: the task in hand is finished first, and no more are asked for. sleep: how
    to sleep until there is work, where the organization wakes workers (listen_at), in place of asking again and again.

    Answers whether it ended well: False when its last task was given back with stop, or, with once, was not reported
    done or decomposed.
    """
    stopped = threading.Event() if stop is None else stop
    asking: Ask = {"wait_s": MAX_WAIT_S, **(ask or {})}
    loop = _Worker(client, organization, work, stopped)
    reached = False
    asleep = None if once else sleep
    # Whether it was told how to sleep: then an ask need not be held first.
    sleeps = False
    while not stopped.is_set():
        try:
            now: Ask = {**asking, "wait_s": 0} if sleeps else asking
            given = client.ask_for_work(organization=organization, wake=True, **now) if asleep else client.ask_for_work(organization=organization, **now)
        except (TodospaceError, NoAnswer) as e:
            if once or not reached or not is_passing(e):
                raise
            log.warning("could not ask for work: %s", e)
            stopped.wait(RETRY_AFTER_S)
            continue
        reached = True
        if given["outcome"] == "task":
            if stopped.is_set():
                # Stopped while the ask was waiting: do not start on what it brought.
                loop.give_back(given, WORKER_STOPPED)
                break
            ok, then = loop.work_on(given)
            if once or then == "stop":
                return ok
            if then == "wait":
                stopped.wait(RETRY_AFTER_S)
            continue
        log.debug("nothing to do: %s", given["reason"])
        if once:
            return True
        waited = not sleeps and asking["wait_s"] != 0 and given["reason"] in _WAITED_FOR
        wake = given.get("wake")
        sleeps = asleep is not None and wake is not None
        if asleep is not None and wake is not None:
            try:
                asleep(wake, stopped)
                continue
            except CannotListen as e:
                log.warning("asking again and again instead: %s", e)
                asleep, sleeps = None, False
        # Waiting for work it can do already took wait_s; anything else, wait as told.
        if not waited:
            stopped.wait(given["retry_after_s"])
    return True
