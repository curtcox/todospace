# Fixed costs, loss budget and reserve

For whoever runs an instance. The figures are proposals, taken from the sibling services, until the
operator confirms them.

| What | Amount | Why |
|---|---|---|
| Fixed costs | about $11.20 a year | A domain. The Cloudflare plan is shared with the other services, and accounted for by tally. |
| Loss budget | $300 a year (proposed) | The most to lose to mistakes, abuse and spikes before stopping to find out why. |
| Reserve to aim for | about $311 | A year of both. tally holds what users have prepaid, and its own buffer for chargebacks. |

- **Until the reserve is full** prices leave a third (`target` in [the cost model](../../pricing/costs.ts)). After that
  the operator may lower it, to no less than 15%.
- **Hard limits:** set a billing alert with Cloudflare at a twelfth of the loss budget above what is expected. An organization's own
  budget, and its payer's allowance in tally, stop what it can spend.
- **Each quarter,** compare the invoices with what `get_usage` says was sold, correct the cost model, and run `pnpm run prices`.
