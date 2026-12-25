// What people who are no members reported to a public organization (PLAN §2.5), until an owner accepts it or not.
import { useSignal } from "@preact/signals";
import { rolesGive, type ReplyOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { attempt, pagesOf, present, relative } from "./forms.ts";
import { TaskLink, useList, useMessage, type Change } from "./parts.tsx";
import { client, current, org } from "./session.ts";

type Listed = ReplyOf<"list_tasks">["tasks"][number];

/** count: how many there are among the tasks the page shows; it is asked for again when that changes. */
export function Offered({ count, change }: { count: number; change: Change }) {
  const tasks = useList<Listed>();
  const { say, message } = useMessage();
  const busy = useSignal(false);
  useEffect(() => {
    void attempt(say, () =>
      tasks.show(
        pagesOf(async (after?: string) => {
          const reply = await client.value.call("list_tasks", { organization: org.value, state: "reported", ...present({ after }) });
          return { items: reply.tasks, next: reply.next };
        }),
      ),
    );
  }, [count]);
  if (tasks.items.value.length === 0) return message;
  const may = rolesGive(current.value?.roles ?? [], "admin:tasks");
  const decide = async (what: () => Promise<string>) => {
    busy.value = true;
    await change(what);
    busy.value = false;
  };
  const accept = (t: Listed) =>
    decide(async () => {
      await client.value.call("accept_task", { organization: org.value, task: t.id });
      return `Accepted: ${t.title}`;
    });
  const decline = (t: Listed) =>
    decide(async () => {
      await client.value.call("cancel_task", { organization: org.value, task: t.id, reason: "Not accepted" });
      return `Not accepted: ${t.title}`;
    });
  return (
    <section class="panel">
      <h2>Reported by people who are no members</h2>
      <p class="quiet">Nobody here vouches for what these say. None is given to a worker, or shown to the public, until an owner accepts it.</p>
      {message}
      <ul class="orgs">
        {tasks.items.value.map((t) => (
          <li key={t.id}>
            <TaskLink {...t} />{" "}
            <small class="quiet">
              by {t.reported_by}, {relative(t.created_at, Date.now())}, for {t.queue}
            </small>
            {t.body && <p class="body">{t.body}</p>}
            {may && (
              <p>
                <button type="button" disabled={busy.value} onClick={() => void accept(t)}>
                  Accept
                </button>{" "}
                <button type="button" class="quiet" disabled={busy.value} onClick={() => void decline(t)}>
                  Decline
                </button>
              </p>
            )}
          </li>
        ))}
      </ul>
      {tasks.more}
    </section>
  );
}
