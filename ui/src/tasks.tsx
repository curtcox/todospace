// The tasks, filtered or searched, a page at a time.
import { useSignal } from "@preact/signals";
import { LONGEST, LIST_LIMITS, OPEN_VIEWS, TASK_STATES, type ReplyOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { attempt, pagesOf, present, relative } from "./forms.ts";
import { Table, TaskLink, typed, useList, useMessage } from "./parts.tsx";
import { client, org } from "./session.ts";

type Listed = ReplyOf<"list_tasks">["tasks"][number];

/** choose: what a button by each task does, in place of a link to its page. */
export function Tasks({ choose }: { choose?: (task: Listed) => void }) {
  const state = useSignal("");
  const view = useSignal("");
  const queue = useSignal("");
  const tasks = useList<Listed>();
  const words = useSignal("");
  const { say, message } = useMessage();

  /** Pages of what the form asks for now: More goes on with that, whatever the form says since. */
  const asked = () => {
    const text = words.value.trim();
    const filter = { organization: org.value, limit: LIST_LIMITS.default, ...present({ state: TASK_STATES.find((s) => s === state.value), queue: queue.value.trim() }) };
    const open = present({ view: OPEN_VIEWS.find((v) => v === view.value) });
    return pagesOf(async (after?: string) => {
      if (text !== "") return { items: (await client.value.call("search_tasks", { ...filter, text })).tasks, next: null };
      const reply = await client.value.call("list_tasks", { ...filter, ...open, ...present({ after }) });
      return { items: reply.tasks, next: reply.next };
    });
  };
  const load = () =>
    attempt(say, async () => {
      await tasks.show(asked());
      say("");
    });
  useEffect(() => {
    void load();
  }, []);

  const filter = (e: Event) => {
    e.preventDefault();
    void load();
  };
  const now = Date.now();

  return (
    <section class="panel">
      <h2>{choose ? "Choose a task" : "Tasks"}</h2>
      <form class="fields" onSubmit={filter}>
        <label>
          Words <input type="search" maxLength={LONGEST.search} {...typed(words)} placeholder="any" />
        </label>
        <label>
          State
          <select {...typed(state)}>
            <option value="">any</option>
            {TASK_STATES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          View
          <select value={words.value.trim() === "" ? view.value : ""} disabled={words.value.trim() !== ""} onChange={(e) => (view.value = e.currentTarget.value)}>
            <option value="">any</option>
            {OPEN_VIEWS.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          Queue <input {...typed(queue)} placeholder="any" />
        </label>
        <button>Show</button>
      </form>
      {message}
      {tasks.items.value.length === 0 ? (
        <p class="quiet">No tasks match.</p>
      ) : (
        <Table head={["Task", "State", "Queue", "Needs", "Importance", "Waiting for", "Reported"]}>
          {tasks.items.value.map((t) => (
            <tr key={t.id}>
              <td>
                {choose ? (
                  <button type="button" class="quiet" onClick={() => { choose(t); }}>
                    {t.title}
                  </button>
                ) : (
                  <TaskLink {...t} />
                )}
                <br />
                <small class="id">{t.id}</small>
              </td>
              <td>{t.view ?? t.state}</td>
              <td>{t.queue}</td>
              <td>{t.needs.join(", ")}</td>
              <td>{t.importance}</td>
              <td>{t.unmet > 0 ? t.unmet : t.not_before && t.view === "later" ? relative(t.not_before, now) : ""}</td>
              <td>{relative(t.created_at, now)}</td>
            </tr>
          ))}
        </Table>
      )}
      {tasks.more}
    </section>
  );
}
