// One policy's settings.
import { useSignal } from "@preact/signals";
import { keysOf, POLICY_SETTINGS, type PolicyView, problemsText, SET_POLICY_INPUT, validate } from "@todospace/spec";
import { num, present, relative } from "../forms.ts";
import { type Change, SAVED } from "../parts.tsx";
import { client, org } from "../session.ts";

const POLICY_TITLES: Record<PolicyView["kind"], string> = { scoring: "The order of work", wip: "How much a worker holds", lease: "How long a worker has", rule: "Tasks the system adds", detector: "What managers are alerted to" };

/** One policy's settings, each described as its operation describes it. */
export function Policy({ policy, change }: { policy: PolicyView; change: Change }) {
  const texts = useSignal<Record<string, string>>(Object.fromEntries(Object.entries(policy.settings).map(([k, v]) => [k, String(v)])));
  const about = new Map<string, string>(Object.entries(POLICY_SETTINGS[policy.kind]).map(([field, { description = "" }]) => [field.replace(/\?$/, ""), description.replace(/^\w+: /, "")]));
  const save = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const settings = Object.fromEntries(keysOf(texts.value).map((k) => [k, num(texts.value[k] ?? "")]));
      const { value, problems } = validate(SET_POLICY_INPUT, { organization: org.value, kind: policy.kind, ...present(settings) });
      if (problems.length > 0) throw new Error(problemsText(problems));
      const { first, would_add, would_alert } = await client.value.call("set_policy", value);
      if (would_alert.length > 0) return `${SAVED} Found now: ${would_alert.slice(0, 5).map((a) => a.explanation).join("; ")}.`;
      if (would_add.length > 0) return `${SAVED} With these all along, it would have added a task about: ${would_add.slice(0, 5).map((t) => `${t.title} (${t.rule})`).join(", ")}.`;
      return first.length === 0 ? SAVED : `${SAVED} First now: ${first.slice(0, 5).map((t) => t.title).join(", ")}.`;
    });
  };
  return (
    <form class="panel" onSubmit={save}>
      <h2>{POLICY_TITLES[policy.kind]}</h2>
      {keysOf(policy.settings).map((k) => (
        <label key={k} class="setting">
          <input type="number" step="any" min={0} value={texts.value[k]} onInput={(e) => (texts.value = { ...texts.value, [k]: e.currentTarget.value })} />
          <span>
            <code>{k}</code>: {about.get(k)}
          </span>
        </label>
      ))}
      <p class="quiet">
        {policy.set_by === null || policy.set_at === null ? "These are the defaults." : `Set by ${policy.set_by} ${relative(policy.set_at, Date.now())}.`} A setting left empty is its default.
      </p>
      <button>Save</button>
    </form>
  );
}
