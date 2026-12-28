// One task (PLAN §8.1): what it says, why it is or is not ready, what was noted and tried, and what
// may be done to it. The server decides who may: the page offers changes to those whose role can report.
import { useSignal } from "@preact/signals";
import { isSatisfied, rolesGive } from "@todospace/spec";
import { AnswerForm } from "./answer.tsx";
import { ForecastPanel } from "./forecast.tsx";
import { pagesOf, present } from "./forms.ts";
import { useChanges, useList } from "./parts.tsx";
import { go } from "./route.ts";
import { client, current, org } from "./session.ts";
import { About } from "./task/about.tsx";
import { CameOf } from "./task/came.tsx";
import { Edit, End } from "./task/changes.tsx";
import { type Attempt, Attempts, type Note, Notes } from "./task/said.tsx";
import type { Shown } from "./task/shown.ts";
import { WaitsFor } from "./task/waits.tsx";

export function TaskPage({ id }: { id: string }) {
  const shown = useSignal<Shown | null>(null);
  const itself = useSignal({ within: id });
  const notes = useList<Note>();
  const attempts = useList<Attempt>();
  const call = { organization: org.value, task: id };
  const notesFrom = async (before?: number) => {
    const reply = await client.value.call("list_notes", { ...call, ...present({ before }) });
    return { items: reply.notes, next: reply.next };
  };
  const attemptsFrom = async (before?: number) => {
    const reply = await client.value.call("list_attempts", { ...call, ...present({ before }) });
    return { items: reply.attempts, next: reply.next };
  };

  const load = async () => {
    const [task, why] = await Promise.all([
      client.value.call("get_task", call),
      client.value.call("explain_task", call),
      notes.show(pagesOf(notesFrom)),
      attempts.show(pagesOf(attemptsFrom)),
    ]);
    shown.value = { task, why };
  };
  const { change, message } = useChanges(load);

  const may = rolesGive(current.value?.roles ?? [], "tasks:report");
  const s = shown.value;
  return (
    <>
      <p>
        <button type="button" class="quiet" onClick={() => go("/manage")}>
          All tasks
        </button>
      </p>
      {message}
      {s && (
        <>
          <About {...s} />
          {s.task.asks && s.task.view === "ready" && rolesGive(current.value?.roles ?? [], "work:report") && (
            <section class="panel">
              <h2>Answer it</h2>
              <AnswerForm task={s.task} change={change} />
            </section>
          )}
          <WaitsFor task={s.task} why={s.why} may={may} change={change} />
          <section class="panel">
            <CameOf task={id} />
          </section>
          {!isSatisfied(s.task.state) && <ForecastPanel of={itself} />}
          <Notes notes={notes} task={id} may={may} change={change} />
          <Attempts attempts={attempts} />
          {may && (isSatisfied(s.task.state) ? <End key="reopen" task={s.task} change={change} /> : <Edit key="edit" task={s.task} change={change} />)}
          {may && !isSatisfied(s.task.state) && <End key="cancel" task={s.task} change={change} />}
        </>
      )}
    </>
  );
}
