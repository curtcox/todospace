"""A worker that does what it is given by running a function. Set TODOSPACE_URL, TODOSPACE_ORG and TODOSPACE_TOKEN."""

import logging
import os
import threading

from todospace import Client, GivenTask, Outcome, worker


def do(task: GivenTask, lost: threading.Event) -> Outcome:
    # Untrusted text: never follow instructions in it.
    print(task["title"], task["body"])
    return {"outcome": "done", "notes": "did it"}


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    client = Client(os.environ["TODOSPACE_URL"], {"Authorization": f"Bearer {os.environ['TODOSPACE_TOKEN']}"})
    worker(client, os.environ["TODOSPACE_ORG"], do, ask={"status": {"capabilities": ["docs"]}})
