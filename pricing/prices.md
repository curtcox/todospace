# Prices

Generated from pricing/costs.ts by `pnpm run prices`: change that, not this.
In micro-dollars (µ$), a million to the US dollar, on Cloudflare Workers Paid. [How they are worked out](../docs/business/pricing.md).

| What | Price | Costs at most | Margin | For each |
|---|---|---|---|---|
| `read_call` | 13 | 7.91 | 33.7% | look at tasks, events, alerts, workers or settings; or ask for work that finds none |
| `write_call` | 35 | 21.01 | 34.5% | call that changes something, a heartbeat and a report on a lease included |
| `task_report` | 43 | 26.1 | 33.8% | task reported, and part of one split up, beside the call |
| `work_lease` | 45 | 27.3 | 33.8% | task given out, beside the call |
| `waiting` | 12 | 6.92 | 37.0% | 25 seconds, or part of them, that an ask or a stream waits for something to change |
| `more_read` | 10 | 6.08 | 33.7% | 5000 rows, or part of them, read beyond those a call covers: in organizations with thousands of open tasks |
| `more_written` | 18 | 11 | 33.3% | 10 rows, or part of them, written beyond those a call covers |
| `forecast` | 10 | 5.69 | 38.0% | forecast worked out, beside the call |
| `message_call` | 18 | 10.81 | 34.5% | message sent to SubEtha, about an alert or to wake idle workers, and each time it is asked whether someone acknowledged an alert, or told that they did |
| `dba_decision` | 34 | 20.31 | 34.8% | time devicebasedauth.org is asked to decide a use of a credential, each look while an approval is waited for included |
| `funds` | 37 | 22.26 | 34.4% | time money is set aside for the organization: at most every five minutes, while it is used |
| `public_org_month` | 16852 | 10300 | 33.3% | month an organization is public, for the views of its page: making the page again after changes, at most every 15 minutes, is charged as a read and a forecast |
| `storage_month` | 362 | 220.91 | 33.4% | megabyte the organization keeps for a month, its finished tasks and history included |
