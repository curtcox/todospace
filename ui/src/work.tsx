// The worker console (PLAN §8.1): ask for work, keep the leases you hold alive, report what
// happened, and report new work. Every action is one operation, called as any client would.
import { useSignal } from "@preact/signals";
import { ASK_LIMITS, DEFAULT_QUEUE, DEFAULT_VALUE_CURVE, FAILURE_CLASSES, IMPORTANCE, REPORT_OUTCOMES, isLeaseLost, list, parts, type FailureClass, type InputOf, type LeaseGrant, type ReplyOf, type ReportOutcome, type TaskView } from "@todospace/spec";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { attempt, errorText, num, present, queuesText, reasonText, relative, type Say } from "./forms.ts";
import { useMessage } from "./parts.tsx";
import { client, current, org } from "./session.ts";

type Held = { lease: LeaseGrant; task: TaskView };

export function Work() {
  const held = useSignal<Held[]>([]);
  const { say, message } = useMessage();
  const reload = async () => {
    await attempt(say, async () => {
      held.value = (await client.value.call("list_my_leases", { organization: org.value })).leases;
    });
  };
  useEffect(() => {
    void reload();
  }, []);

  return (
    <>
      <Ask onLease={reload} say={say} />
      {message}
      <h2>Your work</h2>
      {held.value.length === 0 && <p class="quiet">You hold no leases.</p>}
      {held.value.map((h) => (
        <Lease key={h.lease.id} held={h} onEnd={reload} say={say} />
      ))}
      <ReportNew say={say} />
    </>
  );
}

function Ask({ onLease, say }: { onLease: () => Promise<void>; say: Say }) {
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
    await attempt(say, async () => {
      const reply = await client.value.call("ask_for_work", {
        organization: org.value,
        ...present({ queues: list(queues.value) }),
        ...(Object.keys(status).length > 0 ? { status } : {}),
        ...(wait.value ? { wait_s: ASK_LIMITS.max_wait_s } : {}),
      });
      if (reply.outcome === "task") {
        say(`${reply.resumed ? "You already hold" : "You have"} “${reply.task.title}”: ${reply.task.why}`);
        await onLease();
      } else {
        say(`${reasonText(reply.reason)} Try again in ${String(reply.retry_after_s)} s.`);
      }
    });
    asking.value = false;
  };

  return (
    <form class="panel" onSubmit={ask}>
      <h2>Give me work</h2>
      {current.value?.queues && <p class="quiet">You work in {queuesText(current.value.queues)}: ask for work there, and name one of them in what you report.</p>}
      <div class="fields">
        <label>
          Queues <input value={queues.value} onInput={(e) => (queues.value = e.currentTarget.value)} placeholder="any" />
        </label>
        <label>
          I can do <input value={capabilities.value} onInput={(e) => (capabilities.value = e.currentTarget.value)} placeholder="ts, docs" />
        </label>
        <label>
          At most <input type="number" min={1} value={maxTasks.value} onInput={(e) => (maxTasks.value = e.currentTarget.value)} placeholder="tasks" />
        </label>
        <label class="check">
          <input type="checkbox" checked={wait.value} onChange={(e) => (wait.value = e.currentTarget.checked)} /> Wait for work
        </label>
      </div>
      <button disabled={asking.value}>{asking.value ? "Asking…" : "Give me work"}</button>
    </form>
  );
}

function Lease({ held, onEnd, say }: { held: Held; onEnd: () => Promise<void>; say: Say }) {
  const { task } = held;
  const grant = useSignal(held.lease);
  const now = useSignal(Date.now());
  const call = { organization: org.value, lease: grant.value.id, fence: grant.value.fence };

  // Heartbeats while the page is open (PLAN §3.1): one every heartbeat_every_s.
  useEffect(() => {
    const beat = async () => {
      try {
        grant.value = await client.value.call("heartbeat", { organization: org.value, lease: grant.value.id, fence: grant.value.fence });
      } catch (e) {
        say(`“${task.title}”: ${errorText(e)}`);
        if (isLeaseLost(e)) await onEnd();
      }
    };
    const beats = setInterval(() => void beat(), grant.value.heartbeat_every_s * 1000);
    const tick = setInterval(() => (now.value = Date.now()), 15_000);
    return () => {
      clearInterval(beats);
      clearInterval(tick);
    };
  }, [grant.value.id]);

  const release = () =>
    attempt(say, async () => {
      await client.value.call("release", call);
      say(`Gave back “${task.title}”.`);
      await onEnd();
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
      {task.body && <p class="body">{task.body}</p>}
      <Report call={call} title={task.title} urgent={task.value_curve.kind !== DEFAULT_VALUE_CURVE.kind} onEnd={onEnd} say={say}>
        <button class="quiet" type="button" onClick={() => void release()}>
          Give it back
        </button>
      </Report>
    </article>
  );
}

type LeaseCall = { organization: string; lease: string; fence: number };

function Report({ call, title, urgent, onEnd, say, children }: { call: LeaseCall; title: string; urgent: boolean; onEnd: () => Promise<void>; say: Say; children: ComponentChildren }) {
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
        return { ...base, outcome: "done" };
      case "decomposed":
        return { ...base, outcome: "decomposed", parts: parts(pieces.value), keep_first: keepFirst.value };
      case "failed":
        return { ...base, outcome: "failed", failure: { class: failure.value, ...present({ detail: detail.value }) } };
    }
  };

  const report = async (e: Event) => {
    e.preventDefault();
    try {
      say(reportText(await client.value.call("report_done", input()), title));
    } catch (err) {
      say(isLeaseLost(err) ? `${errorText(err)} Your report is kept for review.` : errorText(err));
    }
    await onEnd();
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
          Hours spent <input type="number" min={0} step="any" value={effort.value} onInput={(e) => (effort.value = e.currentTarget.value)} />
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
      {outcome.value === "decomposed" && (
        <label class="wide">
          Parts, one per line: <code>[key] Title after: other-key</code>
          {urgent && (
            <>
              . This task has a deadline or is urgent: put <code>!urgent</code> after the title of each part that is too. The others can wait.
            </>
          )}
          <textarea rows={4} value={pieces.value} onInput={(e) => (pieces.value = e.currentTarget.value)} />
        </label>
      )}
      {outcome.value === "failed" && (
        <label class="wide">
          What went wrong <textarea rows={2} value={detail.value} onInput={(e) => (detail.value = e.currentTarget.value)} />
        </label>
      )}
      <label class="wide">
        Notes <textarea rows={2} value={notes.value} onInput={(e) => (notes.value = e.currentTarget.value)} />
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
      return `“${title}” failed${reply.not_before ? `; it can be tried again ${relative(reply.not_before, Date.now())}` : ""}.`;
  }
}

function ReportNew({ say }: { say: Say }) {
  const title = useSignal("");
  const body = useSignal("");
  const queue = useSignal("");
  const needs = useSignal("");
  const importance = useSignal(String(IMPORTANCE.default));
  const after = useSignal("");

  const report = async (e: Event) => {
    e.preventDefault();
    const task = {
      title: title.value.trim(),
      ...present({ body: body.value, queue: queue.value.trim(), needs: list(needs.value), importance: num(importance.value), after: list(after.value) }),
    };
    await attempt(say, async () => {
      const reply = await client.value.call("report_needed", { organization: org.value, tasks: [task] });
      say(`Reported “${task.title}” (${reply.created.map((c) => (c.possible_duplicate_of === null ? c.id : `${c.id}, which may repeat ${c.possible_duplicate_of}`)).join(", ")}).`);
      // Every field starts over, so the next task does not quietly inherit this one's queue or needs.
      title.value = body.value = queue.value = needs.value = after.value = "";
      importance.value = String(IMPORTANCE.default);
    });
  };

  return (
    <form class="panel" onSubmit={report}>
      <h2>Report work that needs doing</h2>
      <label class="wide">
        Title <input required maxLength={200} value={title.value} onInput={(e) => (title.value = e.currentTarget.value)} />
      </label>
      <label class="wide">
        Details <textarea rows={3} value={body.value} onInput={(e) => (body.value = e.currentTarget.value)} />
      </label>
      <div class="fields">
        <label>
          Queue <input value={queue.value} onInput={(e) => (queue.value = e.currentTarget.value)} placeholder={DEFAULT_QUEUE} />
        </label>
        <label>
          Needs <input value={needs.value} onInput={(e) => (needs.value = e.currentTarget.value)} placeholder="ts, docs" />
        </label>
        <label>
          Importance <input type="number" min={IMPORTANCE.min} max={IMPORTANCE.max} value={importance.value} onInput={(e) => (importance.value = e.currentTarget.value)} />
        </label>
        <label>
          After <input value={after.value} onInput={(e) => (after.value = e.currentTarget.value)} placeholder="task ids" />
        </label>
      </div>
      <button>Report</button>
    </form>
  );
}
