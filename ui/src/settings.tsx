// An owner's settings (PLAN §7): the organization's name, whether it gives out work, the queues it
// declares, and the policies that decide the order of work, limits and leases.
import { useSignal } from "@preact/signals";
import { POLICY_SETTINGS, SET_POLICY_INPUT, keysOf, validate, type PauseReply, type PolicyView, type QueueView } from "@todospace/spec";
import { num, present, relative } from "./forms.ts";
import { SAVED, useChanges, type Change } from "./parts.tsx";
import { client, current, loadOrganizations, org } from "./session.ts";

type Shown = { queues: QueueView[]; policies: PolicyView[]; paused: PauseReply["paused"] };

export function Settings() {
  const shown = useSignal<Shown | null>(null);
  const load = async () => {
    const call = { organization: org.value };
    const [{ queues }, { policies }, { paused }] = await Promise.all([client.value.call("list_queues", call), client.value.call("list_policies", call), client.value.call("get_outstanding", call)]);
    shown.value = { queues, policies, paused };
  };
  const { change, message } = useChanges(load);
  const s = shown.value;
  return (
    <>
      {message}
      <Name change={change} />
      {s && (
        <>
          <Pause paused={s.paused} change={change} />
          <Queues queues={s.queues} change={change} />
          {s.policies.map((p) => (
            <Policy key={`${p.kind} ${String(p.version)}`} policy={p} change={change} />
          ))}
        </>
      )}
    </>
  );
}

function Name({ change }: { change: Change }) {
  const name = useSignal(current.value?.name ?? "");
  const rename = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const renamed = await client.value.call("update_organization", { organization: org.value, name: name.value.trim() });
      await loadOrganizations();
      return `It is called ${renamed.name} now.`;
    });
  };
  return (
    <form class="panel" onSubmit={rename}>
      <h2>Name</h2>
      <div class="fields">
        <label>
          What members see it called <input required maxLength={100} value={name.value} onInput={(e) => (name.value = e.currentTarget.value)} />
        </label>
        <button>Rename</button>
      </div>
    </form>
  );
}

function Pause({ paused, change }: { paused: Shown["paused"]; change: Change }) {
  const reason = useSignal("");
  const submit = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      if (paused) {
        await client.value.call("resume_organization", { organization: org.value });
        return "Work is given out again.";
      }
      await client.value.call("pause_organization", { organization: org.value, ...present({ reason: reason.value.trim() }) });
      reason.value = "";
      return "Paused.";
    });
  };
  return (
    <form class="panel" onSubmit={submit}>
      <h2>Giving out work</h2>
      <p class="quiet">
        {paused
          ? `Paused by ${paused.by} ${relative(paused.at, Date.now())}${paused.reason === null ? "" : `: ${paused.reason}`}.`
          : "While paused, no new work is given out. Workers keep what they hold, and work can still be reported."}
      </p>
      <div class="fields">
        {!paused && (
          <label>
            Why <input maxLength={500} value={reason.value} onInput={(e) => (reason.value = e.currentTarget.value)} />
          </label>
        )}
        <button>{paused ? "Resume" : "Pause"}</button>
      </div>
    </form>
  );
}

function Queues({ queues, change }: { queues: readonly QueueView[]; change: Change }) {
  const queue = useSignal("");
  const description = useSignal("");
  const declare = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("create_queue", { organization: org.value, queue: queue.value.trim(), ...present({ description: description.value.trim() }) });
      queue.value = description.value = "";
      return `Declared ${made.queue}.`;
    });
  };
  const remove = (name: string) =>
    change(async () => {
      await client.value.call("remove_queue", { organization: org.value, queue: name });
      return `${name} is no longer declared.`;
    });
  return (
    <section class="panel">
      <h2>Declared queues</h2>
      {queues.length === 0 ? (
        <p class="quiet">None, so a task may name any queue. Once one is declared, new tasks go only in those declared and in default.</p>
      ) : (
        <table>
          <tbody>
            {queues.map((q) => (
              <tr key={q.queue}>
                <td>{q.queue}</td>
                <td>{q.description}</td>
                <td>
                  <button type="button" class="quiet" onClick={() => void remove(q.queue)}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form class="fields" onSubmit={declare}>
        <label>
          Queue <input required value={queue.value} onInput={(e) => (queue.value = e.currentTarget.value)} placeholder="docs" />
        </label>
        <label>
          What goes in it <input maxLength={500} value={description.value} onInput={(e) => (description.value = e.currentTarget.value)} />
        </label>
        <button>Declare</button>
      </form>
    </section>
  );
}

const POLICY_TITLES: Record<PolicyView["kind"], string> = { scoring: "The order of work", wip: "How much a worker holds", lease: "How long a worker has" };

/** One policy's settings, each described as its operation describes it. */
function Policy({ policy, change }: { policy: PolicyView; change: Change }) {
  const typed = useSignal<Record<string, string>>(Object.fromEntries(Object.entries(policy.settings).map(([k, v]) => [k, String(v)])));
  const about = new Map<string, string>(Object.entries(POLICY_SETTINGS[policy.kind]).map(([field, { description = "" }]) => [field.replace(/\?$/, ""), description.replace(/^\w+: /, "")]));
  const save = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const settings = Object.fromEntries(keysOf(typed.value).map((k) => [k, num(typed.value[k] ?? "")]));
      const { value, problems } = validate(SET_POLICY_INPUT, { organization: org.value, kind: policy.kind, ...present(settings) });
      if (problems.length > 0) throw new Error(problems.map((p) => `${p.path} ${p.message}`).join("; "));
      const { first } = await client.value.call("set_policy", value);
      return first.length === 0 ? SAVED : `${SAVED} First now: ${first.slice(0, 5).map((t) => t.title).join(", ")}.`;
    });
  };
  return (
    <form class="panel" onSubmit={save}>
      <h2>{POLICY_TITLES[policy.kind]}</h2>
      {keysOf(policy.settings).map((k) => (
        <label key={k} class="setting">
          <input type="number" step="any" min={0} value={typed.value[k]} onInput={(e) => (typed.value = { ...typed.value, [k]: e.currentTarget.value })} />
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
