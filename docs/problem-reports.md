# Problem reports

How the people who run an instance hear that something is wrong with it: from the instance itself, and from anyone
who uses it. [SubEtha](https://subetha.us/docs/) carries both kinds, sealed to the operator's public key, so that nobody
else can read them, SubEtha included. An instance takes and sends none until its operator names a topic of their own.

## Turning them on

1. Make the topic and its key, once, with SubEtha's CLI. The private key stays on your computer: keep a copy, since
   without it nobody can read the reports.

   ```bash
   subetha reports init @you/todospace-reports
   ```

2. Put the line it prints in the instance file, as the environment's `problem_reports`, and deploy:

   ```json
   "problem_reports": { "topic": "@you/todospace-reports", "key": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }, "days": 30 }
   ```

   It is public: pages are given it. A private key there is refused.

3. Read them with `subetha reports list @you/todospace-reports` and `subetha reports show`, or in the **Reports** tab of SubEtha's console.

You pay SubEtha for each report and each day it is kept, at most $0.02 a day unless you change the topic's limit. Never use
another operator's topic: your people's reports would go to them.

## From the instance itself

Nobody presses anything. The Worker tells you of what only you can put right:

| What | When |
|---|---|
| An error nobody expected (`internal`), and work of its own that failed, such as settling charges | At once |
| Something not set up, such as `ledger_not_set_up`, `no_sealing_key` or `bad_provider_config` | At once |
| A service it needs that is out of reach, such as `ledger_unavailable` | Once it has gone on for 10 minutes |

The same fault in the same operation is one report. While it goes on there is another each day, saying how often it
happened since. There are at most 10 a day, whatever goes wrong; what is over that waits for the next. When SubEtha can't
be reached they are tried again each hour, for a week. A call never waits for a report, nor fails for one. A refusal that the caller can put right, such as `payment_required`,
is never reported.

A report holds the error's code and reason, the operation, how often, the first and last time, which commit is deployed,
and Cloudflare's id for one of the requests, which finds it in the Worker's logs. It never holds what a call said, who made
it, in which organization, or the error's own message, since that may repeat a task.

A Worker that can't start, or can't run its Durable Objects, can't tell you so.

## From a person

**Report a problem** is at the foot of every page, signed in or not, and is offered after a fault. An error in the page itself, which
the Worker never sees, is offered too, and never sent by itself. The dialog shows exactly what would be sent and has room for the person's own words.
Nothing goes until they press **Send report**. It holds:

- the first word of the page's address, which commit is deployed, the browser, its language and the screen's size
- which pages were shown, by fixed names
- the calls the page made: the operation's path without what was filled in, how each ended, and Cloudflare's request id
- errors: their kind, and where in the program they were, not their text
- what the person writes

What looks like a password, a key, an email address or a phone number is removed. Other words that are private can't be recognized, so
the dialog asks the person to read it.

`todospace report-problem` does the same from a terminal. After a fault the CLI prints the command that reports it. It needs
a person: a script or an agent is never asked, and nothing is sent.

Each report has a number. Whoever sent it can quote that to have it deleted: `subetha reports delete @you/todospace-reports <number>`.
