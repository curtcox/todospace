// The capabilities an organization declares, and what each name stands for.
import { useSignal } from "@preact/signals";
import { type CapabilityView, list, LONGEST } from "@todospace/spec";
import { type Change, Table, typed } from "../parts.tsx";
import { client, org } from "../session.ts";

export function Capabilities({ capabilities, change }: { capabilities: readonly CapabilityView[]; change: Change }) {
  const name = useSignal("");
  const others = useSignal("");
  const implies = useSignal("");
  const peopleOnly = useSignal(false);
  const declare = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("set_capability", { organization: org.value, capability: name.value.trim(), also_called: list(others.value), implies: list(implies.value), people_only: peopleOnly.value });
      name.value = others.value = implies.value = "";
      peopleOnly.value = false;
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
      <p class="quiet">What a task needs and a worker offers is a name, which means only itself unless it is declared here. What only people may offer, no agent can: make a task need it, such as <code>owner-decides</code>, to have a person do or answer it. To keep it to some people, limit what the other members may offer on the Members page.</p>
      {capabilities.length > 0 && (
        <Table head={["Capability", "Also called", "Implies", "Offered by", ""]}>
          {capabilities.map((c) => (
            <tr key={c.capability}>
              <td>{c.capability}</td>
              <td>{c.also_called.join(", ")}</td>
              <td>{c.implies.join(", ")}</td>
              <td>{c.people_only ? "people only" : "any worker"}</td>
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
        <label class="check">
          <input type="checkbox" checked={peopleOnly.value} onChange={(e) => (peopleOnly.value = e.currentTarget.checked)} /> Only people may offer it
        </label>
        <button>Declare</button>
      </form>
    </section>
  );
}
