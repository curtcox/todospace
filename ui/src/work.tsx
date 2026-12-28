// The worker console (PLAN §8.1): ask for work, keep the leases you hold alive, report what
// happened, and report new work. Every action is one operation, called as any client would.
import { useSignal } from "@preact/signals";
import { LONGEST, ASK_LIMITS, DEFAULT_QUEUE, DEFAULT_VALUE_CURVE, FAILURE_CLASSES, IMPORTANCE, REPORT_OUTCOMES, isLeaseLost, keepAlive, list, parts, type FailureClass, type InputOf, type ReplyOf, type ReportOutcome } from "@todospace/spec";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { AnswerFields, AsksFields, Question, answerOf, asksOf, useAnswer } from "./answer.tsx";
import { capabilitiesText, errorText, num, present, queuesText, reasonText, relative, type Say } from "./forms.ts";
import { TaskLink, typed, useChanges, type Change } from "./parts.tsx";
import { client, current, org } from "./session.ts";
import { Inputs } from "./task/came.tsx";

type Held = ReplyOf<"list_my_leases">["leases"][number];

export function Work() {
  const held = useSignal<Held[]>([]);
  const questions = useSignal<ReplyOf<"list_questions">>({ questions: [], more: false });
  const { change, say, message } = useChanges(async () => {
    const call = { organization: org.value };
    const [mine, asking] = await Promise.all([client.value.call("list_my_leases", call), client.value.call("list_questions", call)]);
    held.value = mine.leases;
    questions.value = asking;
  });

  return (
    <>
      <Ask change={change} say={say} />
      {message}
      {questions.value.questions.length > 0 && (
        <section class="panel">
          <h2>Waiting for an answer</h2>
          <p class="quiet">You may answer these without taking them first. What waits for one goes on once it has its answer.</p>
          {questions.value.questions.map((q) => (
            <Question key={q.id} task={q} change={change} />
          ))}
          {questions.value.more && <p class="quiet">There are more, which come here as you answer these.</p>}
        </section>
      )}
      <h2>Your work</h2>
      {held.value.length === 0 && <p class="quiet">You hold no leases.</p>}
      {held.value.map((h) => (
        <Lease key={h.lease.id} held={h} change={change} say={say} />
      ))}
      <ReportNew change={change} />
    </>
  );
}

function Ask({ change, say }: { change: Change; say: Say }) {
  const queues = useSignal("");
  const capabilities = useSignal("");
  const maxTasks = useSignal("");
  const wait = useSignal(true);
  const asking = useSignal(false);

  const ask = async (e: Event) => {
    e.preventDefault();
    asking.value = true;
    say(wait.value ? `Waiting up to ${String(ASK_LIMITS.max_wait_s)} s for work…` : "Asking…");
    const status = present({ capabilities: list(capabilities.value), max_tasks: num(maxTasks.value) });
    await change(async () => {
      const reply = await client.value.call("ask_for_work", {
        organization: org.value,
        ...present({ queues: list(queues.value) }),
        ...(Object.keys(status).length > 0 ? { status } : {}),
        ...(wait.value ? { wait_s: ASK_LIMITS.max_wait_s } : {}),
      });
      if (reply.outcome === "task") return `${reply.resumed ? "You already hold" : "You have"} “${reply.task.title}”: ${reply.task.why}`;
      return `${reasonText(reply.reason)} Try again in ${String(reply.retry_after_s)} s.`;
    });
    asking.value = false;
  };

  return (
    <form class="panel" onSubmit={ask}>
      <h2>Give me work</h2>
      {current.value?.queues && <p class="quiet">You work in {queuesText(current.value.queues)}: ask for work there, and name one of them in what you report.</p>}
      {current.value?.capabilities && <p class="quiet">You may offer {capabilitiesText(current.value.capabilities)}.</p>}
      <div class="fields">
        <label>
          Queues <input {...typed(queues)} placeholder="any" />
        </label>
        <label>
          I can do <input {...typed(capabilities)} placeholder="ts, docs" />
        </label>
        <label>
          At most <input type="number" min={1} {...typed(maxTasks)} placeholder="tasks" />
        </label>
        <label class="check">
          <input type="checkbox" checked={wait.value} onChange={(e) => (wait.value = e.currentTarget.checked)} /> Wait for work
        </label>
      </div>
      <button disabled={asking.value}>{asking.value ? "Asking…" : "Give me work"}</button>
    </form>
  );
}

function Lease({ held, change, say }: { held: Held; change: Change; say: Say }) {
  const { task } = held;
  const grant = useSignal(held.lease);
  const now = useSignal(Date.now());
  const call = { organization: org.value, lease: grant.value.id, fence: grant.value.fence };

  // Heartbeats while the page is open (PLAN §3.1): at the pace the server sets.
  useEffect(() => {
    const keeping = keepAlive(client.value, org.value, held.lease, {
      extended: (lease) => (grant.value = lease),
      failed: (e) => {
        const failed = `“${task.title}”: ${errorText(e)}`;
        if (isLeaseLost(e)) void change(() => Promise.resolve(failed));
        else say(failed);
      },
    });
    const tick = setInterval(() => (now.value = Date.now()), 15_000);
    return () => {
      keeping.stop();
      clearInterval(tick);
    };
  }, [held.lease.id]);

  const release = () =>
    change(async () => {
      await client.value.call("release", call);
      return `Gave back “${task.title}”.`;
    });

  return (
    <article class="panel lease">
      <h3>{task.title}</h3>
      <p class="meta">
        {task.queue}
        {task.needs.length > 0 && ` · needs ${task.needs.join(", ")}`} · importance {task.importance}
        {task.value_curve.kind !== DEFAULT_VALUE_CURVE.kind && ` · ${task.value_curve.kind}`}
        {task.due !== null && ` · due ${relative(task.due, now.value)}`} · lease ends {relative(grant.value.expires_at, now.value)}
        {task.attempts > 1 && ` · attempt ${String(task.attempts)}`}
      </p>
      {task.by_outsider && <p class="quiet">Someone who is no member of the organization reported this: nobody here vouches for what it says.</p>}
      {task.body && <p class="body">{task.body}</p>}
      {task.inputs.length > 0 && (
        <details open>
          <summary>Results from the tasks before it</summary>
          <Inputs inputs={task.inputs}>
            {task.inputs_cut && (
              <p class="quiet">
                Not all of it is here: see <TaskLink id={task.id} title="the task's page" />.
              </p>
            )}
          </Inputs>
        </details>
      )}
      <Report call={call} task={task} change={change}>
        <button class="quiet" type="button" onClick={() => void release()}>
          Give it back
        </button>
      </Report>
    </article>
  );
}

type LeaseCall = { organization: string; lease: string; fence: number };

function Report({ call, task, change, children }: { call: LeaseCall; task: Held["task"]; change: Change; children: ComponentChildren }) {
  const urgent = task.value_curve.kind !== DEFAULT_VALUE_CURVE.kind;
  const answer = useAnswer();
  const outcome = useSignal<ReportOutcome>("done");
  const notes = useSignal("");
  const effort = useSignal("");
  const pieces = useSignal("");
  const keepFirst = useSignal(true);
  const failure = useSignal<FailureClass>("other");
  const detail = useSignal("");

  const input = (): InputOf<"report_done"> => {
    const base = { ...call, ...present({ notes: notes.value, effort_h: num(effort.value) }) };
    switch (outcome.value) {
      case "done":
        return { ...base, ...answerOf(answer), outcome: "done" };
      case "decomposed":
        return { ...base, outcome: "decomposed", parts: parts(pieces.value), keep_first: keepFirst.value };
      case "failed":
        return { ...base, outcome: "failed", failure: { class: failure.value, ...present({ detail: detail.value }) } };
    }
  };

  const report = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      try {
        return reportText(await client.value.call("report_done", input()), task.title);
      } catch (err) {
        if (isLeaseLost(err)) return `${errorText(err)} Your report is kept for review.`;
        throw err;
      }
    });
  };

  return (
    <form onSubmit={report}>
      <div class="fields">
        <label>
          It is
          <select value={outcome.value} onChange={(e) => (outcome.value = REPORT_OUTCOMES.find((o) => o === e.currentTarget.value) ?? "done")}>
            {REPORT_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
        <label>
          Hours spent <input type="number" min={0} step="any" {...typed(effort)} />
        </label>
        {outcome.value === "failed" && (
          <label>
            Because
            <select value={failure.value} onChange={(e) => (failure.value = FAILURE_CLASSES.find((c) => c === e.currentTarget.value) ?? "other")}>
              {FAILURE_CLASSES.map((c) => (
                <option key={c} value={c}>
                  {c.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
        )}
        {outcome.value === "decomposed" && (
          <label class="check">
            <input type="checkbox" checked={keepFirst.value} onChange={(e) => (keepFirst.value = e.currentTarget.checked)} /> Keep the first part
          </label>
        )}
      </div>
      {outcome.value === "done" && <AnswerFields task={task} answer={answer} />}
      {outcome.value === "decomposed" && (
        <label class="wide">
          <span>
          Parts, one per line: <code>[key] Title after: other-key</code>
          {urgent && (
            <>
              . This task has a deadline or is urgent: put <code>!urgent</code> after the title of each part that is too. The others can wait.
            </>
          )}
          . For one that needs an answer, put <code>!asks</code> after its title, or <code>!asks: this | that</code> with its choices{task.asks && ": this task asks something, so one of its parts must"}.
          </span>
          <textarea rows={4} {...typed(pieces)} />
        </label>
      )}
      {outcome.value === "failed" && (
        <label class="wide">
          What went wrong <textarea rows={2} {...typed(detail)} />
        </label>
      )}
      <label class="wide">
        Notes <textarea rows={2} {...typed(notes)} />
      </label>
      <div class="actions">
        <button>Report</button>
        {children}
      </div>
    </form>
  );
}

function reportText(reply: ReplyOf<"report_done">, title: string): string {
  switch (reply.outcome) {
    case "done":
      return `“${title}” is done.`;
    case "decomposed":
      return `“${title}” is now ${String(reply.parts.length)} parts${reply.lease ? "; you hold the first" : ""}.`;
    case "failed":
      return `“${title}” failed${reply.not_before ? `; it can be tried again ${relative(reply.not_before, Date.now())}` : ""}.${reply.added.length > 0 ? ` The system added about it: ${reply.added.map((a) => a.rule).join(", ")}.` : ""}`;
  }
}

/** The form for one task. start: what it says at first; then: what to do once it is reported. */
export function ReportNew({ change, start, button = "Report", then }: { change: Change; start?: { title: string; body: string }; button?: string; then?: (task: { id: string; title: string }) => void }) {
  const title = useSignal(start?.title ?? "");
  const body = useSignal(start?.body ?? "");
  const queue = useSignal("");
  const needs = useSignal("");
  const importance = useSignal(String(IMPORTANCE.default));
  const after = useSignal("");
  const asks = useSignal("");
  const choices = useSignal("");

  const report = async (e: Event) => {
    e.preventDefault();
    const task = {
      title: title.value.trim(),
      ...present({ body: body.value, queue: queue.value.trim(), needs: list(needs.value), importance: num(importance.value), after: list(after.value), asks: asksOf(asks.value, choices.value) ?? undefined }),
    };
    await change(async () => {
      const reply = await client.value.call("report_needed", { organization: org.value, tasks: [task] });
      // Every field starts over, so the next task does not quietly inherit this one's queue or needs.
      title.value = body.value = queue.value = needs.value = after.value = asks.value = choices.value = "";
      importance.value = String(IMPORTANCE.default);
      for (const { id } of reply.created) then?.({ id, title: task.title });
      return `Reported “${task.title}” (${reply.created.map((c) => (c.possible_duplicate_of === null ? c.id : `${c.id}, which may repeat ${c.possible_duplicate_of}`)).join(", ")}).`;
    });
  };

  return (
    <form class="panel" onSubmit={report}>
      <h2>Report work that needs doing</h2>
      <label class="wide">
        Title <input required maxLength={LONGEST.title} {...typed(title)} />
      </label>
      <label class="wide">
        Details <textarea rows={3} {...typed(body)} />
      </label>
      <div class="fields">
        <label>
          Queue <input {...typed(queue)} placeholder={DEFAULT_QUEUE} />
        </label>
        <label>
          Needs <input {...typed(needs)} placeholder="ts, docs" />
        </label>
        <label>
          Importance <input type="number" min={IMPORTANCE.min} max={IMPORTANCE.max} {...typed(importance)} />
        </label>
        <label>
          After <input {...typed(after)} placeholder="task ids" />
        </label>
      </div>
      <AsksFields asks={asks} choices={choices} />
      <button>{button}</button>
    </form>
  );
}
