// What a task waits for.
import { useSignal } from "@preact/signals";
import { isSatisfied, rolesGive } from "@todospace/spec";
import { type Change, TaskLink, typed } from "../parts.tsx";
import { client, current, org } from "../session.ts";
import type { Shown, Task } from "./shown.ts";

export function WaitsFor({ task, why, may, change }: { task: Task; why: Shown["why"]; may: boolean; change: Change }) {
  const after = useSignal("");
  const call = { organization: org.value, task: task.id };
  const canChange = may && !isSatisfied(task.state);
  const maySay = rolesGive(current.value?.roles ?? [], "admin:tasks");
  const add = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      await client.value.call("add_edge", { ...call, after: after.value.trim() });
      after.value = "";
      return "It waits for that too.";
    });
  };
  const stop = (id: string) =>
    canChange && (
      <button
        type="button"
        class="quiet"
        onClick={() =>
          void change(async () => {
            await client.value.call("remove_edge", { ...call, after: id });
            return "It no longer waits for that.";
          })
        }
      >
        Stop waiting
      </button>
    );
  const waits = why.waits_for.length + why.waits_for_external.length > 0;
  if (!waits && !canChange) return null;
  return (
    <section class="panel">
      <h2>Waits for</h2>
      {waits ? (
        <ul class="orgs">
          {why.waits_for.map((w) => (
            <li key={w.id}>
              <TaskLink {...w} /> ({w.state}) {stop(w.id)}
            </li>
          ))}
          {why.waits_for_external.map(({ id, external }) => (
            <li key={id}>
              {external.source} {external.id} (outside the organization) {stop(id)}
              {maySay && (
                <button
                  type="button"
                  class="quiet"
                  onClick={() =>
                    void change(async () => {
                      const { waited } = await client.value.call("satisfy_external", { organization: org.value, external });
                      return waited > 1 ? `None of the ${String(waited)} tasks waits for that now.` : "It no longer waits for that.";
                    })
                  }
                >
                  It has happened
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p class="quiet">Nothing unfinished.</p>
      )}
      {canChange && (
        <form class="fields" onSubmit={add}>
          <label>
            Another task <input required {...typed(after)} placeholder="task id" />
          </label>
          <button>Wait for it</button>
        </form>
      )}
    </section>
  );
}
