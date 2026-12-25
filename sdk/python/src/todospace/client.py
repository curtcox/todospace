"""A small client for any todospace instance: a method for each operation, and typed errors.

It does what spec/src/client.ts does, which spec/vectors/wire.json holds both to.
"""

from __future__ import annotations

import http.client
import json
import re
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Mapping, Sequence
from typing import Any, NamedTuple
from urllib.parse import quote, urlencode, urljoin

from ._operations import APPROVAL_RETRY_S, NO_ANSWER, OPERATIONS, RATE_LIMITED, RETRY_DELAYS_S, Calls

Headers = Mapping[str, str] | Callable[[str, str], Mapping[str, str]]

_JSON = "application/json"
# Longer than an ask for work may be held.
_TIMEOUT_S = 60.0


class TodospaceError(Exception):
    """A call the instance refused. code is one of spec/errors.json, and body the rest of what it said."""

    def __init__(self, status: int, error: Mapping[str, Any]) -> None:
        super().__init__(str(error.get("message", f"HTTP {status}")))
        self.status = status
        self.code = str(error.get("code", "internal"))
        self.body = dict(error)

    def __str__(self) -> str:
        """The message, with the problems the server listed unless it already names them."""
        message = super().__str__()
        problems = self.body.get("problems")
        listed = "; ".join(" ".join(str(p[k]) for k in ("path", "message") if isinstance(p.get(k), str)) for p in problems if isinstance(p, dict)) if isinstance(problems, list) else ""
        return f"{message} ({listed})" if listed and listed not in message else message


class NoAnswer(Exception):
    """A call that got no answer, or only part of one. It may have been carried out."""


class Approval(NamedTuple):
    """A call waiting for someone's approval: when to make it again, and where they may approve it, if not where they usually do."""

    retry_after_s: float
    approve_url: str | None


def approval_of(e: BaseException) -> Approval | None:
    """The approval a refused call waits for; None for any other refusal."""
    if not isinstance(e, TodospaceError) or e.code != "step_up_required" or e.body.get("reason") != "approval_pending":
        return None
    after, url = e.body.get("retry_after_s"), e.body.get("approve_url")
    return Approval(
        after if isinstance(after, (int, float)) else APPROVAL_RETRY_S,
        url if isinstance(url, str) and re.fullmatch(r"https?://[\x21-\x7e]+", url) else None,
    )


def is_passing(e: BaseException) -> bool:
    """Whether the same call may work later: it got no answer, waits for an approval, or could not be served now."""
    if isinstance(e, TodospaceError):
        return e.status >= 500 or e.status == RATE_LIMITED or approval_of(e) is not None
    return isinstance(e, NoAnswer)


def is_lease_lost(e: BaseException) -> bool:
    """Whether a call was refused because its lease ended or moved on: there is nothing left to report on."""
    return isinstance(e, TodospaceError) and e.code == "lease_lost"


class Request(NamedTuple):
    method: str
    url: str
    body: bytes | None


def _text(value: Any) -> str:
    """A value as a path or a query holds it. Lists are comma-separated."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, (list, tuple)):
        return ",".join(_text(v) for v in value)
    return str(value)


def request_for(name: str, input: Mapping[str, Any], base_url: str, *, dry_run: bool = False) -> Request:
    """The HTTP request for one operation call."""
    op = OPERATIONS[name]
    rest = dict(input)
    missing = [k for k in re.findall(r"\{(\w+)\}", op.path) if k not in rest]
    if missing:
        raise TypeError(f"{name} needs {', '.join(missing)}")
    path = re.sub(r"\{(\w+)\}", lambda m: quote(_text(rest.pop(m[1])), safe="!~*'()"), op.path)
    query = {k: _text(v) for k, v in rest.items() if v is not None} if op.bodyless else {}
    if dry_run:
        query["dry_run"] = "true"
    url = urljoin(base_url if base_url.endswith("/") else f"{base_url}/", path.removeprefix("/"))
    # allow_nan would write NaN, which is not JSON.
    body = None if op.bodyless else json.dumps(rest, ensure_ascii=False, allow_nan=False).encode()
    return Request(op.method, f"{url}?{urlencode(query)}" if query else url, body)


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """An instance never redirects a call, and following one would take the credential along, to wherever it leads."""

    def redirect_request(self, *_args: Any) -> None:
        return None


class _Answer(NamedTuple):
    status: int
    type: str
    text: bytes


class Client(Calls):
    """Calls an instance.

    headers say who is calling: a mapping, or a function of the method and URL, asked for each try, as DPoP proofs need.
    retry_delays_s is how long to wait before each retry of a call that got no answer; () never retries. That is safe:
    a write carries the same idempotency key each time.
    approvals_wait_s is how long to go on making a call that waits for someone's approval; by default it is refused at once.
    asked is told once for each such call.
    """

    def __init__(
        self,
        base_url: str,
        headers: Headers | None = None,
        *,
        retry_delays_s: Sequence[float] = RETRY_DELAYS_S,
        approvals_wait_s: float = 0,
        asked: Callable[[Approval], None] | None = None,
        timeout_s: float = _TIMEOUT_S,
    ) -> None:
        if not base_url.startswith(("https://", "http://")):
            raise ValueError(f"an instance's address begins with https://, not {base_url!r}")
        self.base_url = base_url
        self._headers: Headers = {} if headers is None else headers
        self._delays = tuple(retry_delays_s)
        self._approvals_wait_s = approvals_wait_s
        self._asked = asked
        self._timeout_s = timeout_s
        self._opener = urllib.request.build_opener(_NoRedirects)

    def send(self, name: str, input: dict[str, Any], *, dry_run: bool = False, idempotency_key: str | None = None) -> Any:
        """Call an operation by name. Its own method says what it takes and answers."""
        key = idempotency_key
        if key is None and OPERATIONS[name].keyed and not dry_run:
            key = str(uuid.uuid4())
        request = request_for(name, input, self.base_url, dry_run=dry_run)
        until = time.time() + self._approvals_wait_s
        told = False
        while True:
            try:
                return self._read(self._answered(request, key))
            except TodospaceError as e:
                approval = approval_of(e)
                if approval is None or self._approvals_wait_s <= 0 or time.time() + approval.retry_after_s > until:
                    raise
            if not told and self._asked is not None:
                self._asked(approval)
            told = True
            time.sleep(approval.retry_after_s)

    def _answered(self, request: Request, key: str | None) -> _Answer:
        """The first answer, trying again after each delay when there is none; then whatever the last try gave."""
        for delay in self._delays:
            try:
                answer = self._once(request, key)
            except NoAnswer:
                answer = None
            if answer is not None and answer.status not in NO_ANSWER:
                return answer
            time.sleep(delay)
        return self._once(request, key)

    def _once(self, request: Request, key: str | None) -> _Answer:
        method, url, body = request
        given = self._headers(method, url) if callable(self._headers) else self._headers
        headers = {**({} if body is None else {"Content-Type": _JSON}), **({} if key is None else {"Idempotency-Key": key}), "User-Agent": "todospace-python", **given}
        try:
            try:
                with self._opener.open(urllib.request.Request(url, data=body, headers=headers, method=method), timeout=self._timeout_s) as res:
                    return _Answer(res.status, res.headers.get("Content-Type", ""), res.read())
            except urllib.error.HTTPError as e:
                with e:
                    return _Answer(e.code, e.headers.get("Content-Type", ""), e.read())
        except (OSError, http.client.HTTPException) as e:
            raise NoAnswer(f"no answer from {self.base_url}: {e}") from e

    @staticmethod
    def _read(answer: _Answer) -> Any:
        ok = 200 <= answer.status < 300
        if _JSON not in answer.type:
            what = answer.type or "no content type"
            raise TodospaceError(answer.status, {"code": "internal" if ok else "unavailable", "message": f"expected JSON, got {what} (HTTP {answer.status})"})
        body = json.loads(answer.text)
        if ok:
            return body
        error = body.get("error") if isinstance(body, dict) else None
        raise TodospaceError(answer.status, error if isinstance(error, dict) else {})
