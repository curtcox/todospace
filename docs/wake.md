# Waking idle workers

A worker with nothing to do asks again and again. Where an owner has set a **wake topic** at
[SubEtha](https://subetha.us/docs/), it can listen there instead, and is told when there is work for it.

## Set up

At SubEtha, whoever is to pay for the messages picks a topic under their handle, such as `@ana/work`, and makes two
tokens limited to it: one with the scope `publish`, for todospace, and one with the scope `subscribe`, for the workers.

Here, an owner gives the topic and the first token under Settings, **Where idle workers are woken from**, or calls
`set_wake_topic` (`PUT /v1/organizations/{organization}/wake-topic`). It needs a fresh approval. A message is sent at
once to try the token. The topic may be the one alerts go to, but whoever subscribes to that is sent these too.

Each worker gets the second token:

- `todospace work`: in the environment, as `TODOSPACE_WAKE_TOKEN`.
- TypeScript: `worker({ …, sleep: listenAt({ token }) }, …)`.
- Python: `worker(…, sleep=listen_at(token))`.

The token goes to subetha.us, or to the SubEtha you name (`TODOSPACE_WAKE_URL`, or `origin`), never to an address the instance
gives. A worker that may not listen says so, and asks again and again as before. One asked to do a single task
(`--once`) never sleeps.

## For a client of your own

1. Ask with `"wake": true`. If there is nothing, `try_again_later` has `wake`: `{topic, tag, since, recheck_s}`. It is not
   there if no topic is set, or if waiting would not help: the worker holds all it may, or its hours are over.
2. Listen at `GET https://subetha.us/{topic}/json?tags_any={tag}&since={since}`, which streams a JSON object a line. Lines
   that aren't messages, such as `open` and `keepalive`, have no such tag. If the stream ends, begin again.
3. When a message with the tag comes, or after `recheck_s`, ask again. Someone else may have been given the task by then.

`recheck_s` is an hour, or less if a task the worker could do becomes ready at a known time sooner.

## Who is woken

A little after work becomes ready (2 seconds, so that tasks reported together take one message, and asks that are held go
first), each sleeper is put to the same choice as if it had asked. Those who would be given a task are woken, one for each
task, those asleep longest first. If work is still there a minute later, the next are: a worker that was told may be gone.
Places where one worker runs with the same ask are woken together.

A message has only tags made at random for each ask, so a subscriber learns when there is work, and nothing of what or for whom.

If a message can't be sent it is tried again after a minute, then two, and so on up to an hour. Why the last one failed is under
Settings and in `get_wake_topic`. A worker not woken still asks within the hour.

## What it costs

SubEtha charges the topic's owner for the messages and for the streams. todospace charges the organization's payer a
`message_call` ([prices](../pricing/prices.md)) for each message, which wakes up to 16, and nothing while a worker sleeps.

## For whoever runs the instance

The same settings as for alerts ([alerts.md](alerts.md#for-whoever-runs-the-instance)). In local mode a stand-in streams what was
sent: set `TODOSPACE_WAKE_URL` to the instance's address with `/dev/subetha`, and give any token.

## What checks it

`worker/test/org/waking.test.ts` (who is woken, and when), `spec/test/wake.test.ts` and `sdk/python/tests/test_wake.py`
(listening), and `e2e/tests/settings.spec.ts` (from the page to a worker woken).

**Not tried:** the real SubEtha, since no instance is deployed.
