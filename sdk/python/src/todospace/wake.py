"""Sleeping until there is work: listening at the SubEtha topic that ask_for_work names in wake for the message with
this worker's tag, in place of asking again and again.

It does what spec/src/wake.ts does.
"""

from __future__ import annotations

import http.client
import json
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import TypeAlias
from urllib.parse import urlencode

from ._operations import RATE_LIMITED, RETRY_AFTER_S, SUBETHA_ORIGIN, WakeUp

# Sleeps until woken, the time is up, or stopped. Raises CannotListen when it can't, and won't be able to.
Sleep: TypeAlias = Callable[[WakeUp, threading.Event], None]

# Longer than SubEtha is silent: a stream has a keepalive now and then.
_SILENT_S = 120.0
# How soon it notices that it was stopped.
_LOOK_S = 0.25


class CannotListen(Exception):
    """SubEtha refused, as with a token that may not subscribe to the topic."""


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """Following a redirect would take the token along, to wherever it leads."""

    def redirect_request(self, *_args: object) -> None:
        return None


class _Listening:
    """Listens in a thread, since reading a stream can't be interrupted. Left alone, it ends at the stream's next line."""

    def __init__(self, url: str, token: str, tag: str) -> None:
        self.over = threading.Event()
        self.refused: CannotListen | None = None
        self._request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
        self._tag = tag
        threading.Thread(target=self._listen, name="todospace-wake", daemon=True).start()

    def _listen(self) -> None:
        while not self.over.is_set():
            try:
                if self._hears():
                    self.over.set()
                    return
            except urllib.error.HTTPError as e:
                e.close()
                if e.code < 500 and e.code != RATE_LIMITED:
                    self.refused = CannotListen(f"SubEtha does not let this worker listen: HTTP {e.code}")
                    self.over.set()
                    return
            except (OSError, http.client.HTTPException, ValueError):
                pass
            # It ended or never began: since has it told again of what was sent meanwhile.
            self.over.wait(RETRY_AFTER_S)

    def _hears(self) -> bool:
        """Read one stream until it has the message, or ends."""
        with urllib.request.build_opener(_NoRedirects).open(self._request, timeout=_SILENT_S) as stream:
            for line in stream:
                if self.over.is_set():
                    return False
                said = json.loads(line) if line.strip() else None
                if isinstance(said, dict) and self._tag in (said.get("tags") or []):
                    return True
        return False


def listen_at(token: str, *, origin: str = SUBETHA_ORIGIN) -> Sleep:
    """A way to sleep, for worker().

    token: a SubEtha token with the scope subscribe on the topic, from the topic's owner, for workers. It goes to SubEtha
    only. origin: another SubEtha than subetha.us. It is for you to say, not for the instance: your token goes there.
    """

    def sleep(wake: WakeUp, stop: threading.Event) -> None:
        until = time.monotonic() + wake["recheck_s"]
        query = urlencode({"tags_any": wake["tag"], "since": wake["since"]})
        listening = _Listening(f"{origin}/{wake['topic']}/json?{query}", token, wake["tag"])
        try:
            while not stop.is_set() and (left := until - time.monotonic()) > 0:
                if listening.over.wait(min(_LOOK_S, left)):
                    break
        finally:
            listening.over.set()
        if listening.refused is not None:
            raise listening.refused

    return sleep
