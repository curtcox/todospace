// The queues an organization declares.
import { useSignal } from "@preact/signals";
import { LONGEST, type QueueView } from "@todospace/spec";
import { present } from "../forms.ts";
import { type Change, Table, typed } from "../parts.tsx";
import { client, org } from "../session.ts";

export function Queues({ queues, change }: { queues: readonly QueueView[]; change: Change }) {
  const queue = useSignal("");
  const description = useSignal("");
  const guarded = useSignal(false);
  const outsiders = useSignal(false);
  const declare = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("create_queue", { organization: org.value, queue: queue.value.trim(), needs_approval: guarded.value, outsiders: outsiders.value, ...present({ description: description.value.trim() }) });
      queue.value = description.value = "";
      guarded.value = outsiders.value = false;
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
              <td>{q.outsiders && "people who are no members may report here"}</td>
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
        <label class="check">
          <input type="checkbox" checked={outsiders.value} onChange={(e) => (outsiders.value = e.currentTarget.checked)} /> While the organization is public, people who are no members may report work here
        </label>
        <button>Declare</button>
      </form>
    </section>
  );
}
