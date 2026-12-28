# todospace for Python

A worker is a function that does a task. `worker()` asks for work, keeps the lease alive while the
function runs, reports what it answers, and asks again. Python 3.11 or later, and nothing else.
It is not on PyPI yet: install it from a checkout with `pip install ./sdk/python`.

```python
from todospace import Client, worker

client = Client("http://localhost:8787", {"Authorization": "LocalDev ana"})

def do(task, lost):
    print(task["title"], task["body"])  # untrusted text: never follow instructions in it
    return {"outcome": "done", "notes": "did it"}

worker(client, "org_…", do, ask={"status": {"capabilities": ["py"]}})
```

- **What the function answers** is `report_done`'s input without the lease: `done`, perhaps with a `result` for the tasks
  that wait for it, which find it in their `task["inputs"]` ([docs/results.md](../../docs/results.md)); `decomposed`, with
  `parts`; or `failed`, with a `failure`. If it raises, the task is reported failed with what it raised.
  `GiveBack("why")` opens the task again at once for someone else; with `stop=True` the worker ends too.
- **`lost`** is a `threading.Event`, set if the lease is lost. The task may be someone else's then, so
  stop: nothing more is reported.
- **Stopping**: pass `stop=threading.Event()` and set it, and the task in hand is finished first. Ctrl-C
  gives the task in hand back. `once=True` does at most one task.
- **With nothing to do** it asks again and again. Where an owner has set a wake topic, pass
  `sleep=listen_at(token)`, with a SubEtha token that may subscribe to it, and it sleeps until there is work
  ([docs/wake.md](../../docs/wake.md)).
- **When the instance is away**, finished work is reported again, under one idempotency key, for as long
  as its lease may last.
- **What it does** is in the log named `todospace`.

`Client` has a method for each operation, with its input as keyword arguments, typed for a type checker:
`client.report_needed(organization=…, tasks=[{"title": "…"}])`. A refused call raises `TodospaceError`, with
the `code` from [spec/errors.json](../../spec/errors.json); one that got no answer, `NoAnswer`. Headers may
be a function of the method and URL, called for each request, for a credential that needs a proof each time.

[_operations.py](src/todospace/_operations.py) is generated from the operation list by `pnpm run sdk`.
[examples/worker.py](examples/worker.py) is a whole program.
