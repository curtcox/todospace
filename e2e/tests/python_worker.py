"""A worker for python.spec.ts, made with sdk/python: works as ana until there is nothing ready."""

import os
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[2] / "sdk" / "python" / "src"))

from todospace import Client, GivenTask, Outcome, worker

ORG = os.environ["TODOSPACE_ORG"]
client = Client(os.environ["TODOSPACE_URL"], {"Authorization": f"LocalDev {os.environ['TODOSPACE_AS']}"})


def do(task: GivenTask, _lost: threading.Event) -> Outcome:
    [held] = client.list_my_leases(organization=ORG)["leases"]
    client.heartbeat(organization=ORG, lease=held["lease"]["id"], fence=held["lease"]["fence"])
    if task["title"] == "Plan":
        return {"outcome": "decomposed", "parts": [{"key": "a", "title": "Café"}, {"title": "Break", "after": ["a"]}]}
    if task["title"] == "Break":
        raise RuntimeError("it broke")
    return {"outcome": "done", "notes": "did it — in Python"}


for _ in range(3):
    print(worker(client, ORG, do, once=True, ask={"wait_s": 0}))
