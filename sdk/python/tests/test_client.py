"""The client: requests as spec/vectors/wire.json has them, and calls to a server that does not always answer."""

from __future__ import annotations

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from todospace import Approval, Client, NoAnswer, TodospaceError, is_passing
from todospace.client import request_for

VECTORS = Path(__file__).parents[3] / "spec" / "vectors" / "wire.json"


class Requests(unittest.TestCase):
    def test_vectors(self) -> None:
        for case in json.loads(VECTORS.read_text())["cases"]:
            with self.subTest(case["name"]):
                method, url, body = request_for(case["operation"], case["input"], case.get("base", "https://todospace.test"), dry_run=case.get("dry_run", False))
                at = urlsplit(url)
                self.assertEqual((method, at.path, dict(parse_qsl(at.query))), (case["method"], case["path"], case["query"]))
                self.assertEqual(None if body is None else json.loads(body), case.get("body"))

    def test_a_call_without_what_its_path_needs_is_not_made(self) -> None:
        with self.assertRaisesRegex(TypeError, "get_task needs task"):
            request_for("get_task", {"organization": "org_1"}, "https://todospace.test")


Answer = tuple[int, Any] | None


class Server(ThreadingHTTPServer):
    """Gives its answers in turn, repeating the last; None hangs up without one."""

    def __init__(self, *answers: Answer) -> None:
        super().__init__(("127.0.0.1", 0), _Handler)
        self.answers = list(answers)
        self.asked: list[tuple[str, dict[str, str]]] = []
        self.url = f"http://127.0.0.1:{self.server_address[1]}"

    def __enter__(self) -> Server:
        threading.Thread(target=self.serve_forever, args=(0.01,), daemon=True).start()
        return self

    def __exit__(self, *_: object) -> None:
        self.shutdown()
        self.server_close()


class _Handler(BaseHTTPRequestHandler):
    server: Server

    def _answer(self) -> None:
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.server.asked.append((self.path, {k.lower(): v for k, v in self.headers.items()}))
        answers = self.server.answers
        answer = answers.pop(0) if len(answers) > 1 else answers[0]
        if answer is None:
            self.close_connection = True
            return
        status, body = answer
        is_text = isinstance(body, str)
        data = (body if is_text else json.dumps(body)).encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html" if is_text else "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        if status == 302:
            self.send_header("Location", "/elsewhere")
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = _answer

    def log_message(self, *_: object) -> None:
        pass


PENDING = (403, {"error": {"code": "step_up_required", "message": "wait", "reason": "approval_pending", "retry_after_s": 0, "approve_url": "https://approve.test/1"}})
ME = {"id": "ana"}


class CallsToAServer(unittest.TestCase):
    def test_sends_again_with_the_same_key_what_got_no_answer(self) -> None:
        with Server(None, (503, "down"), (200, {"created": []})) as server:
            client = Client(server.url, {"Authorization": "LocalDev ana"}, retry_delays_s=(0, 0))
            self.assertEqual(client.report_needed(organization="org_1", tasks=[{"title": "A"}]), {"created": []})
            self.assertEqual({h["authorization"] for _, h in server.asked}, {"LocalDev ana"})
            keys = [h.get("idempotency-key") for _, h in server.asked]
            self.assertEqual((len(keys), len(set(keys))), (3, 1))
            self.assertIsNotNone(keys[0])

    def test_a_read_or_a_dry_run_has_no_key(self) -> None:
        with Server((200, ME)) as server:
            client = Client(server.url)
            client.whoami()
            client.report_needed(organization="org_1", tasks=[], dry_run=True)
            self.assertEqual([h.get("idempotency-key") for _, h in server.asked], [None, None])

    def test_raises_when_there_is_never_an_answer(self) -> None:
        with Server(None) as server:
            with self.assertRaises(NoAnswer) as raised:
                Client(server.url, retry_delays_s=(0,)).whoami()
            self.assertTrue(is_passing(raised.exception))
            self.assertEqual(len(server.asked), 2)

    def test_a_refusal_has_its_code_and_problems(self) -> None:
        body = {"error": {"code": "validation_failed", "message": "no", "problems": [{"path": "title", "message": "is required"}]}}
        with Server((422, body)) as server, self.assertRaisesRegex(TodospaceError, r"^no \(title is required\)$") as raised:
            Client(server.url).whoami()
        self.assertEqual((raised.exception.code, raised.exception.status, is_passing(raised.exception)), ("validation_failed", 422, False))

    def test_a_page_that_is_not_json_is_no_reply(self) -> None:
        with Server((200, "<p>Sign in to the network</p>")) as server, self.assertRaisesRegex(TodospaceError, "expected JSON, got text/html"):
            Client(server.url).whoami()

    def test_never_follows_a_redirect_which_would_take_the_credential_along(self) -> None:
        with Server((302, {})) as server:
            with self.assertRaises(TodospaceError) as raised:
                Client(server.url, {"Authorization": "Bearer secret"}).whoami()
            self.assertEqual((raised.exception.status, [path for path, _ in server.asked]), (302, ["/v1/me"]))

    def test_headers_are_made_for_each_try(self) -> None:
        made: list[tuple[str, str]] = []

        def headers(method: str, url: str) -> dict[str, str]:
            made.append((method, url))
            return {"DPoP": str(len(made))}

        with Server((503, {}), (200, ME)) as server:
            Client(server.url, headers, retry_delays_s=(0,)).whoami()
            self.assertEqual([h["dpop"] for _, h in server.asked], ["1", "2"])
            self.assertEqual(made, [("GET", f"{server.url}/v1/me")] * 2)

    def test_waits_for_an_approval_only_if_told_to(self) -> None:
        with Server(PENDING) as server, self.assertRaises(TodospaceError):
            Client(server.url).whoami()
        asked: list[Approval] = []
        with Server(PENDING, PENDING, (200, ME)) as server:
            self.assertEqual(Client(server.url, approvals_wait_s=5, asked=asked.append).whoami(), ME)
        self.assertEqual(asked, [Approval(0, "https://approve.test/1")])


if __name__ == "__main__":
    unittest.main()
