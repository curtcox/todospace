// The capabilities an organization declares, and what each name stands for.
import { useSignal } from "@preact/signals";
import { type CapabilityView, list, LONGEST, type ReplyOf } from "@todospace/spec";
import { present } from "../forms.ts";
import { type Change, Table, typed } from "../parts.tsx";
import { client, org } from "../session.ts";

type Member = ReplyOf<"list_members">["members"][number];

/** Who may offer it, by name where they are a member still. */
function offeredBy({ only_members, people_only }: CapabilityView, members: readonly Member[]): string {
  const names = only_members?.map((id) => members.find((m) => m.principal === id)?.display_name ?? id).join(", ");
  return people_only ? `${names ?? "people"} only, and no agent` : names === undefined ? "any worker" : `${names} only`;
}

export function Capabilities({ capabilities, members, change }: { capabilities: readonly CapabilityView[]; members: readonly Member[]; change: Change }) {
  const name = useSignal("");
  const others = useSignal("");
  const implies = useSignal("");
  const peopleOnly = useSignal(false);
  const only = useSignal<readonly string[]>([]);
  const declare = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("set_capability", { organization: org.value, capability: name.value.trim(), also_called: list(others.value), implies: list(implies.value), people_only: peopleOnly.value, ...present({ only_members: [...only.value] }) });
      name.value = others.value = implies.value = "";
      peopleOnly.value = false;
      only.value = [];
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
      <p class="quiet">What a task needs and a worker offers is a name, which means only itself unless it is declared here. To have a task done, or a question answered, by some members alone, declare a capability that only they may offer, such as <code>owner-decides</code>, and make the task need it.</p>
      {capabilities.length > 0 && (
        <Table head={["Capability", "Also called", "Implies", "Offered by", ""]}>
          {capabilities.map((c) => (
            <tr key={c.capability}>
              <td>{c.capability}</td>
              <td>{c.also_called.join(", ")}</td>
              <td>{c.implies.join(", ")}</td>
              <td>{offeredBy(c, members)}</td>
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
        <fieldset>
          <legend>Only these members may offer it (none ticked: any may)</legend>
          {members.map((m) => (
            <label key={m.principal} class="check" title={m.principal}>
              <input type="checkbox" checked={only.value.includes(m.principal)} onChange={(e) => (only.value = e.currentTarget.checked ? [...only.value, m.principal] : only.value.filter((id) => id !== m.principal))} /> {m.display_name}
            </label>
          ))}
        </fieldset>
        <label class="check">
          <input type="checkbox" checked={peopleOnly.value} onChange={(e) => (peopleOnly.value = e.currentTarget.checked)} /> No agent may offer it, even one on their account
        </label>
        <button>Declare</button>
      </form>
    </section>
  );
}
