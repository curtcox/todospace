// The capabilities an organization declares, and what each name stands for.
import { useSignal } from "@preact/signals";
import { type CapabilityView, list, LONGEST } from "@todospace/spec";
import { type Change, Table, typed } from "../parts.tsx";
import { client, org } from "../session.ts";

export function Capabilities({ capabilities, change }: { capabilities: readonly CapabilityView[]; change: Change }) {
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
