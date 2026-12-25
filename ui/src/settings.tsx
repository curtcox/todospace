// An owner's settings (PLAN §7): the organization's name, whether it gives out work, the queues and
// capabilities it declares, and the policies that decide the order of work, limits and leases.
import { useSignal } from "@preact/signals";
import { DELETED_KEPT_DAYS, LONGEST, POLICY_SETTINGS, SET_POLICY_INPUT, keysOf, list, problemsText, validate, type AlertTopicView, type CapabilityView, type PauseReply, type PolicyView, type QueueView, type Usage, type WakeTopicView } from "@todospace/spec";
import { Money } from "./billing.tsx";
import { ExportButton } from "./export.tsx";
import { attempt, num, present, relative } from "./forms.ts";
import { useChanges, typed, useMessage, Table, SAVED, type Change } from "./parts.tsx";
import { AlertTopic, WakeTopic } from "./topics.tsx";
import { client, current, leaveOrganization, loadOrganizations, org } from "./session.ts";

type Shown = { capabilities: CapabilityView[]; queues: QueueView[]; policies: PolicyView[]; paused: PauseReply["paused"]; alertsTo: AlertTopicView | null; wakesFrom: WakeTopicView | null };

export function Settings() {
  const usage = useSignal<Usage | null>(null);
  const shown = useSignal<Shown | null>(null);
  const load = async () => {
    const call = { organization: org.value };
    // First, and on its own: it is free, and what follows is refused while nobody can pay, which is put right there.
    usage.value = await client.value.call("get_usage", call);
    const [{ queues }, { capabilities }, { policies }, { paused }, alertTopic, wakeTopic] = await Promise.all([client.value.call("list_queues", call), client.value.call("list_capabilities", call), client.value.call("list_policies", call), client.value.call("get_outstanding", call), client.value.call("get_alert_topic", call), client.value.call("get_wake_topic", call)]);
    shown.value = { queues, capabilities, policies, paused, alertsTo: alertTopic.sent_to, wakesFrom: wakeTopic.sent_to };
  };
  const { change, message } = useChanges(load);
  const s = shown.value;
  return (
    <>
      {message}
      <Name change={change} />
      {usage.value && <Money usage={usage.value} change={change} />}
      <Export />
      {s && (
        <>
          <Pause paused={s.paused} change={change} />
          <AlertTopic key={s.alertsTo?.topic} sentTo={s.alertsTo} change={change} />
          <WakeTopic key={s.wakesFrom?.topic} sentTo={s.wakesFrom} change={change} />
          <Queues queues={s.queues} change={change} />
          <Capabilities capabilities={s.capabilities} change={change} />
          {s.policies.map((p) => (
            <Policy key={`${p.kind} ${String(p.version)}`} policy={p} change={change} />
          ))}
        </>
      )}
      <Delete />
    </>
  );
}

/** A copy of everything, as a file. Offered whether or not anyone pays. */
function Export() {
  const { say, message } = useMessage();
  return (
    <section class="panel">
      <h2>Export</h2>
      <p>Everything this organization holds, as one JSON file: tasks, attempts, notes, events, settings, spending and members. It has names and private work in it.</p>
      <ExportButton organization={org.value} say={say} />
      {message}
    </section>
  );
}

/** Deleting it, with a copy offered first. */
function Delete() {
  const { say, message } = useMessage();
  const name = useSignal("");
  const called = current.value?.name ?? "";
  const remove = async (e: Event) => {
    e.preventDefault();
    // The list it goes back to shows it among those deleted, and until when.
    await attempt(say, async () => {
      await client.value.call("delete_organization", { organization: org.value, name: name.value.trim() });
      await loadOrganizations();
      leaveOrganization();
    });
  };
  return (
    <form class="panel" onSubmit={remove}>
      <h2>Delete this organization</h2>
      <p>
        Nobody can use it from then on, and nobody pays for it. For {String(DELETED_KEPT_DAYS)} days an owner can bring it back, from the list of organizations. After that everything it holds is erased for good. Save a copy first:
      </p>
      <ExportButton organization={org.value} say={say} />
      {message}
      <div class="fields">
        <label>
          Type its name, {called}, to delete it <input required autocomplete="off" maxLength={LONGEST.organization_name} {...typed(name)} />
        </label>
        <button disabled={name.value.trim() !== called}>Delete</button>
      </div>
    </form>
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
          What members see it called <input required maxLength={LONGEST.organization_name} {...typed(name)} />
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
            Why <input maxLength={LONGEST.remark} {...typed(reason)} />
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
  const guarded = useSignal(false);
  const declare = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("create_queue", { organization: org.value, queue: queue.value.trim(), needs_approval: guarded.value, ...present({ description: description.value.trim() }) });
      queue.value = description.value = "";
      guarded.value = false;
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
        <Table>
          {queues.map((q) => (
            <tr key={q.queue}>
              <td>{q.queue}</td>
              <td>{q.description}</td>
              <td>{q.needs_approval && "finishing needs approval"}</td>
              <td>
                <button type="button" class="quiet" onClick={() => void remove(q.queue)}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      <form class="fields" onSubmit={declare}>
        <label>
          Queue <input required {...typed(queue)} placeholder="docs" />
        </label>
        <label>
          What goes in it <input maxLength={LONGEST.remark} {...typed(description)} />
        </label>
        <label class="check">
          <input type="checkbox" checked={guarded.value} onChange={(e) => (guarded.value = e.currentTarget.checked)} /> Finishing a task needs a person's approval
        </label>
        <button>Declare</button>
      </form>
    </section>
  );
}

function Capabilities({ capabilities, change }: { capabilities: readonly CapabilityView[]; change: Change }) {
  const name = useSignal("");
  const others = useSignal("");
  const implies = useSignal("");
  const declare = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("set_capability", { organization: org.value, capability: name.value.trim(), also_called: list(others.value), implies: list(implies.value) });
      name.value = others.value = implies.value = "";
      return `Declared ${made.capability}.`;
    });
  };
  const remove = (capability: string) =>
    change(async () => {
      await client.value.call("remove_capability", { organization: org.value, capability });
      return `${capability} means only itself again.`;
    });
  return (
    <section class="panel">
      <h2>Capabilities</h2>
      <p class="quiet">What a task needs and a worker offers is a name, which means only itself unless it is declared here.</p>
      {capabilities.length > 0 && (
        <Table head={["Capability", "Also called", "Implies", ""]}>
          {capabilities.map((c) => (
            <tr key={c.capability}>
              <td>{c.capability}</td>
              <td>{c.also_called.join(", ")}</td>
              <td>{c.implies.join(", ")}</td>
              <td>
                <button type="button" class="quiet" onClick={() => void remove(c.capability)}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      <form class="fields" onSubmit={declare}>
        <label>
          Capability <input required maxLength={LONGEST.capability} {...typed(name)} placeholder="ts" />
        </label>
        <label>
          Also called <input {...typed(others)} placeholder="typescript" />
        </label>
        <label>
          Implies <input {...typed(implies)} placeholder="js" />
        </label>
        <button>Declare</button>
      </form>
    </section>
  );
}

const POLICY_TITLES: Record<PolicyView["kind"], string> = { scoring: "The order of work", wip: "How much a worker holds", lease: "How long a worker has", rule: "Tasks the system adds", detector: "What managers are alerted to" };

/** One policy's settings, each described as its operation describes it. */
function Policy({ policy, change }: { policy: PolicyView; change: Change }) {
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
