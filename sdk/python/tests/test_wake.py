"""Sleeping until SubEtha says there is work, against a stand-in for its streams, as spec/test/wake.test.ts has it."""

from __future__ import annotations

import json
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from todospace import CannotListen, GiveBack, listen_at, worker
from todospace._operations import Calls, WakeUp

WAKE: WakeUp = {"topic": "@ana/work", "tag": "w_1", "since": 100, "recheck_s": 60}


class Listening(unittest.TestCase):
    def setUp(self) -> None:
        self.asked: list[tuple[str, str | None]] = []
        self.answers: list[int | list[dict[str, Any]]] = []
        self.hold = threading.Event()
        test = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                test.asked.append((self.path, self.headers["Authorization"]))
                answer = test.answers.pop(0)
                self.send_response(answer if isinstance(answer, int) else 200)
                self.end_headers()
                if isinstance(answer, int):
                    return
                for said in answer:
                    if "hold" in said:
                        test.hold.wait(5)
                    else:
                        self.wfile.write(json.dumps(said).encode() + b"\n")

            def log_message(self, *_args: Any) -> None:
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(self.hold.set)
        self.sleep = listen_at("se_1", origin=f"http://127.0.0.1:{server.server_port}")
        patched = mock.patch.object(sys.modules["todospace.wake"], "RETRY_AFTER_S", 0.02)
        patched.start()
        self.addCleanup(patched.stop)

    def test_ends_when_the_message_with_the_tag_comes_listening_again_meanwhile(self) -> None:
        self.answers = [[{"event": "open"}], 503, [{"event": "keepalive"}, {"tags": ["w_2"]}, {"tags": ["w_0", "w_1"]}]]
        self.sleep(WAKE, threading.Event())
        self.assertEqual(self.asked, [("/@ana/work/json?tags_any=w_1&since=100", "Bearer se_1")] * 3)

    def test_ends_when_stopped_or_its_time_is_up(self) -> None:
        self.answers = [[{"hold": True}], [{"hold": True}]]
        stop = threading.Event()
        threading.Timer(0.1, stop.set).start()
        began = time.monotonic()
        self.sleep(WAKE, stop)
        self.sleep({**WAKE, "recheck_s": 1}, threading.Event())
        self.assertLess(time.monotonic() - began, 3)

    def test_raises_when_the_token_may_not_listen(self) -> None:
        self.answers = [403]
        with self.assertRaisesRegex(CannotListen, "HTTP 403"):
            self.sleep(WAKE, threading.Event())


class AWorkerThatSleeps(unittest.TestCase):
    def test_holds_no_ask_once_told_how_and_asks_again_and_again_once_it_cannot(self) -> None:
        asked: list[tuple[Any, Any]] = []
        slept: list[WakeUp] = []
        stop = threading.Event()

        class StandIn(Calls):
            def send(self, name: str, input: dict[str, Any], *, dry_run: bool = False, idempotency_key: str | None = None) -> Any:
                asked.append((input["wait_s"], input.get("wake")))
                if len(asked) == 3:
                    stop.set()
                return {"outcome": "try_again_later", "retry_after_s": 0, "reason": "no_ready_work", "wake": WAKE}

        def sleep(wake: WakeUp, _stop: threading.Event) -> None:
            slept.append(wake)
            if len(slept) == 2:
                raise CannotListen("no")

        self.assertTrue(worker(StandIn(), "org_1", lambda _task, _lost: GiveBack("not asked for"), sleep=sleep, stop=stop))
        self.assertEqual(asked, [(25, True), (0, True), (25, None)])


if __name__ == "__main__":
    unittest.main()
