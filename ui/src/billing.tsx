// What the organization spends, who pays for it, and its budgets (PLAN §10), on the settings page.
import { useSignal } from "@preact/signals";
import { dollars, fromDollars, type Usage } from "@todospace/spec";
import { num, present } from "./forms.ts";
import { typed, type Change } from "./parts.tsx";
import { client, org } from "./session.ts";

const ofBudget = (monthly: number | null): string => (monthly === null ? "no limit" : `of ${dollars(monthly)}`);

export function Money({ usage, change }: { usage: Usage; change: Change }) {
  const whose = useSignal("");
  const amount = useSignal("");
  const pay = () =>
    change(async () => {
      await client.value.call("start_paying", { organization: org.value });
      return "You pay for this organization now.";
    });
  const stop = () =>
    change(async () => {
      await client.value.call("stop_paying", { organization: org.value });
      return "Nobody pays for this organization now.";
    });
  const limit = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const most = num(amount.value);
      const set = await client.value.call("set_budget", { organization: org.value, ...present({ principal: whose.value, monthly_microdollars: most === undefined ? undefined : fromDollars(most) }) });
      amount.value = "";
      const who = set.principal ?? "the organization";
      return set.monthly_microdollars === null ? `There is no limit on what ${who} spends.` : `${dollars(set.monthly_microdollars)} a month is the most ${who} spends.`;
    });
  };
  const each = new Map(usage.prices.map((p) => [p.sku, p.each]));
  return (
    <section class="panel">
      <h2>Money</h2>
      <p>
        {usage.payer === null ? "Nobody pays for this organization, so tasks cannot be reported or given out." : `${usage.payer} pays.`} Spent in {usage.month}: {dollars(usage.spent_microdollars)}, {ofBudget(usage.monthly_microdollars)}.
        {usage.allowance_microdollars !== null && ` Left of what you allow todospace: ${dollars(usage.allowance_microdollars)}.`}
      </p>
      <div class="fields">
        <button type="button" onClick={() => void pay()}>
          Pay from my account
        </button>
        {usage.payer !== null && (
          <button type="button" class="quiet" onClick={() => void stop()}>
            Have nobody pay
          </button>
        )}
      </div>
      {usage.by_sku.length > 0 && (
        <table>
          <tbody>
            {usage.by_sku.map((s) => (
              <tr key={s.sku}>
                <td>{String(s.units)} ×</td>
                <td>{each.get(s.sku)}</td>
                <td>{dollars(s.spent_microdollars)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {usage.members.length > 0 && (
        <table>
          <tbody>
            {usage.members.map((m) => (
              <tr key={m.principal}>
                <td>{m.principal}</td>
                <td>
                  {dollars(m.spent_microdollars)}, {ofBudget(m.monthly_microdollars)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form class="fields" onSubmit={limit}>
        <label>
          Whose budget{" "}
          <input {...typed(whose)} placeholder="the whole organization" />
        </label>
        <label>
          Dollars a month <input type="number" min={0} step="any" {...typed(amount)} placeholder="no limit" />
        </label>
        <button>Set budget</button>
      </form>
    </section>
  );
}
