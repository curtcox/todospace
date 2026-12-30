# Alerts on people's phones

todospace looks for what is wrong in each organization (PLAN §5.9), and the Manage page lists it. An owner can
also have each alert sent to a topic at [SubEtha](https://subetha.us/docs/), which tells whoever subscribes to
it, by push, text or phone call.

## Set up

At SubEtha, whoever is to pay for the messages:

1. picks a topic under their handle, such as `@ana/todospace`;
2. makes a token with the scopes `publish` and `subscribe` on that topic and nothing else, with a daily cap.
   `subscribe` is how todospace hears that someone acknowledged a message.

Here, an owner gives both under Settings, **Where alerts are sent**, or calls `set_alert_topic`
(`PUT /v1/organizations/{organization}/alert-topic`). It needs a fresh approval, as an owner's changes do.
A message is sent at once to try the token, so a wrong one is refused. Alerts already open follow: the
latest 20.

Then each manager subscribes to the topic at SubEtha. `get_alert_topic` tells them its name.

## Escalation

This is SubEtha's, set by each subscriber: push at once, say, a text if nobody has answered in a minute, and
a call after three. They choose by how urgent a message is:

| Alert | Priority | |
|---|---|---|
| `critical` | 5 | an overdue task, text that tries to steer workers, work done with a credential just before it was revoked |
| `warning` | 3 | most others |
| `info` | 2 | |

An alert that becomes worse is sent again, as is one that comes back. The tags are the severity and the detector.
A message lasts a day: after that SubEtha escalates it no further, and todospace stops asking about it.
The alert stays open.

## Acknowledging

Once is enough, in either place:

- **At SubEtha** (in its app, by replying to a text, or by a key in a call): the alert is marked as seen here, by
  `system`. The event says by which way, not who: SubEtha doesn't tell. SubEtha has no way to call todospace about
  it, so todospace asks: a minute after sending, then after as long again as it has waited, up to an
  hour. So it can take that long to show here. Escalation stops at once.
- **Here** (`ack_alert`, or Seen on the Manage page): the message is acknowledged at SubEtha, which stops the
  escalation. Muting the alert does the same, and so does its end.

## What a message says

The alert's explanation, which can have a task's title, a worker's name or a sentence of a note in it, the alert's id, the organization's
id and a link to the Manage page. With **ids only**, there is no title and no name: just the severity, which
detector, and the ids of the alert and its task.

## When it doesn't work

A message that can't be sent is tried again after a minute, then two, and so on up to an hour, for a day. Why the
last one failed is under Settings and in `get_alert_topic`. Retrying never sends one twice. If an alert is
answered here while it is unknown whether its message got through, the message is not acknowledged at SubEtha, and
may go on escalating there. To change the
token, set the same topic with the new one, which also tries again at once.

At most 20 alerts wait for an answer at a time; past that only critical ones are sent, until some are
answered. The Manage page lists them all. Nothing is sent while nobody pays for the organization.

## What it costs

SubEtha charges the token's account for messages and for telling people. todospace charges the organization's
payer a `message_call` ([prices](../pricing/prices.md)) for each message sent, and each time it asks about or
acknowledges one: at most about 30 a day for an alert nobody answers.

## For whoever runs the instance

- Set `messaging` to `subetha` in the instance file (PLAN §6.4).
- Set the Worker secret `SEALING_KEY` to a long random text, such as `openssl rand -base64 32` prints. Tokens are encrypted
  with it ([security.md](security.md#secrets)); without it no topic can be set. If it changes, each owner has to give their token again.
- `SUBETHA_ORIGIN` names another SubEtha than subetha.us.

In local mode a stand-in records messages: see `/dev/recordings`, and acknowledge one with
`POST /dev/messages/{id}/ack?via=sms`.

## What checks it

`worker/test/org/telling.test.ts` (when messages are sent, retried, acknowledged each way and given up) and
`worker/test/subetha.test.ts` (the adapter and the encryption), against a small SubEtha written from its
documentation; `e2e/tests/settings.spec.ts` for the page.

**Not tried:** the real SubEtha, since no instance is deployed.
