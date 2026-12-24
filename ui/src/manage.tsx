// A basic manager view (PLAN §8.1): what is wrong or outstanding, who holds what, and the tasks, filtered.
import { useComputed, useSignal, type ReadonlySignal } from "@preact/signals";
import { LONGEST, DAY_MS, DETECTOR_SUBJECTS, LIST_LIMITS, OPEN_VIEWS, TASK_STATES, rolesGive, type AlertView, type InputOf, type Outstanding, type ReplyOf } from "@todospace/spec";
import { useEffect, useRef } from "preact/hooks";
import { DigestPanel } from "./digest.tsx";
import { FlowPanel, type FlowOf } from "./flow.tsx";
import { ForecastPanel } from "./forecast.tsx";
import { attempt, effortText, pagesOf, present, relative } from "./forms.ts";
import { TaskLink, typed, type Change, useChanges, useList, useMessage } from "./parts.tsx";
import { opened } from "./route.ts";
import { client, current, org } from "./session.ts";
import { TaskPage } from "./task.tsx";

const REFRESH_MS = 15_000;
type Listed = ReplyOf<"list_tasks">["tasks"][number];

export function Manage() {
  return opened.value === null ? <Overview /> : <TaskPage key={opened.value} id={opened.value} />;
}

/** How long a mute lasts. */
const MUTE_MS = DAY_MS;

/** What the system has found wrong, for whoever may say they have seen it. */
function Alerts({ alerts, now, change }: { alerts: readonly AlertView[]; now: number; change: Change }) {
  const may = rolesGive(current.value?.roles ?? [], "alerts:ack");
  const ack = (alert: string) =>
    change(async () => {
      await client.value.call("ack_alert", { organization: org.value, alert });
      return "Marked as seen.";
    });
  const mute = (alert: string) =>
    change(async () => {
      await client.value.call("mute_alert", { organization: org.value, alert, until: new Date(Date.now() + MUTE_MS).toISOString() });
      return "Muted for a day.";
    });
  if (alerts.length === 0) return null;
  return (
    <section class="panel">
      <h2>Alerts</h2>
      <table>
        <tbody>
          {alerts.map((a) => (
            <tr key={a.id}>
              <td>
                {a.explanation}
                {DETECTOR_SUBJECTS[a.detector] === "task" && a.subject !== null && (
                  <>
                    {" "}
                    <TaskLink id={a.subject} title="Open it" />
                  </>
                )}
              </td>
              <td>since {relative(a.first_seen, now)}</td>
              <td>{a.state === "muted" && a.muted_until !== null ? `muted, open again ${relative(a.muted_until, now)}` : a.state === "acked" ? "seen" : ""}</td>
              {may && (
                <td>
                  {a.state !== "acked" && (
                    <button type="button" class="quiet" onClick={() => void ack(a.id)}>
                      Seen
                    </button>
                  )}
                  {a.state !== "muted" && (
                    <button type="button" class="quiet" onClick={() => void mute(a.id)}>
                      Mute for a day
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Which work the page is about; all of it while empty. */
type Which = Omit<InputOf<"get_outstanding">, "organization">;

/** Choosing which work the page is about. */
function Filter({ which, show }: { which: ReadonlySignal<Which>; show: (which: Which) => Promise<void> }) {
  const [queue, tag, within, reporter, worker] = [useSignal(""), useSignal(""), useSignal(""), useSignal(""), useSignal("")];
  const submit = (e: Event) => {
    e.preventDefault();
    const [q, t, w, r, h] = [queue, tag, within, reporter, worker].map((f) => f.value.trim());
    void show(present({ queue: q, tag: t, within: w, reported_by: r, worker: h }));
  };
  const w = which.value;
  const only = [
    w.queue !== undefined && `in the queue ${w.queue}`,
    w.tag !== undefined && `tagged ${w.tag}`,
    w.within !== undefined && `${w.within} and its parts`,
    w.reported_by !== undefined && `reported by ${w.reported_by}`,
    w.worker !== undefined && `held by ${w.worker}`,
  ].filter((t) => t !== false);
  return (
    <form class="panel" onSubmit={submit}>
      <h2>Which work</h2>
      <div class="fields">
        <label>
          Queue <input {...typed(queue)} placeholder="any" />
        </label>
        <label>
          Tag <input {...typed(tag)} placeholder="any" />
        </label>
        <label>
          Task, with its parts <input {...typed(within)} placeholder="any" />
        </label>
        <label>
          Reported by <input {...typed(reporter)} placeholder="anyone" />
        </label>
        <label>
          Held by <input {...typed(worker)} placeholder="anyone or nobody" />
        </label>
        <button>Show</button>
      </div>
      <p class="quiet">
        {only.length === 0 ? "Outstanding work, the forecast and flow are of all tasks." : `Outstanding work is only of tasks ${only.join(", ")}.`}
        {w.worker !== undefined && " The forecast and flow are whoever holds them."}
      </p>
    </form>
  );
}

/** What holds up the most work, tasks and things outside together. */
function Blockers({ of: o }: { of: Outstanding }) {
  const all = [
    ...o.blockers.map((b) => ({ ...b, key: b.task, what: <TaskLink id={b.task} title={b.title} />, state: b.state })),
    ...o.blockers_external.map((b) => ({ ...b, key: b.id, what: `${b.external.source} ${b.external.id}`, state: "outside the organization" })),
  ].sort((a, b) => b.effort.p50_h - a.effort.p50_h || b.holds_up - a.holds_up);
  if (all.length === 0) return null;
  return (
    <section class="panel">
      <h2>What holds up the most</h2>
      <table>
        <thead>
          <tr>
            <th>What</th>
            <th>State</th>
            <th>Waiting for it</th>
            <th>Work waiting</th>
          </tr>
        </thead>
        <tbody>
          {all.map((b) => (
            <tr key={b.key}>
              <td>{b.what}</td>
              <td>{b.state}</td>
              <td>{b.holds_up}</td>
              <td>{effortText(b.effort)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Overview() {
  const alerts = useSignal<readonly AlertView[]>([]);
  const outstanding = useSignal<Outstanding | null>(null);
  const now = useSignal(Date.now());

  /** Which work is shown, and which was asked for last: a reply about any other comes too late. */
  const which = useSignal<Which>({});
  const wanted = useRef<Which>(which.value);
  const flowOf = useComputed<FlowOf>(() => {
    const { worker: _, ...rest } = which.value;
    return rest;
  });

  const load = async () => {
    const asked = wanted.current;
    const call = { organization: org.value };
    const [counts, wrong] = await Promise.all([client.value.call("get_outstanding", { ...asked, ...call }), client.value.call("list_alerts", call)]);
    if (wanted.current !== asked) return;
    which.value = asked;
    outstanding.value = counts;
    alerts.value = wrong.alerts;
    now.value = Date.now();
  };
  const { change, say, message } = useChanges(load);
  const show = (next: Which) =>
    attempt(say, async () => {
      wanted.current = next;
      try {
        await load();
        say("");
      } catch (e) {
        // Refused: the page stays about what it shows.
        if (wanted.current === next) wanted.current = which.value;
        throw e;
      }
    });
  useEffect(() => {
    const refresh = () =>
      attempt(say, async () => {
        await load();
        say("");
      });
    const t = setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      clearInterval(t);
    };
  }, []);

  const o = outstanding.value;
  return (
    <>
      {message}
      <Alerts alerts={alerts.value} now={now.value} change={change} />
      <DigestPanel />
      <Filter which={which} show={show} />
      {o && (
        <>
          <section class="panel">
            <h2>Outstanding</h2>
            {o.paused && (
              <p>
                Paused by {o.paused.by} {relative(o.paused.at, now.value)}, so no new work is given out{o.paused.reason === null ? "" : `: ${o.paused.reason}`}.
              </p>
            )}
            <h3 class="sub">Open tasks</h3>
            <dl class="counts">
              {OPEN_VIEWS.map((v) => (
                <div key={v}>
                  <dt>{v}</dt>
                  <dd>{o.open[v]}</dd>
                </div>
              ))}
              <div>
                <dt>ready, but no worker about can do</dt>
                <dd>{o.unassignable}</dd>
              </div>
            </dl>
            {effortText(o.effort.open) !== "" && <p class="quiet">Work in them: {effortText(o.effort.open)}.</p>}
            <h3 class="sub">All tasks, by state</h3>
            <dl class="counts states">
              {o.by_state.map(({ state, count }) => (
                <div key={state}>
                  <dt>{state}</dt>
                  <dd>{count}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section class="panel">
            <h2>Queues</h2>
            {o.by_queue.length === 0 ? (
              <p class="quiet">No open work.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Queue</th>
                    <th>Open</th>
                    <th>Ready</th>
                    <th>Work</th>
                  </tr>
                </thead>
                <tbody>
                  {o.by_queue.map((q) => (
                    <tr key={q.queue}>
                      <td>{q.queue}</td>
                      <td>{q.open}</td>
                      <td>{q.ready}</td>
                      <td>{effortText(q.effort)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <Blockers of={o} />
          <section class="panel">
            <h2>Who holds what</h2>
            {o.leases.length === 0 ? (
              <p class="quiet">Nobody holds a lease.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Worker</th>
                    <th>Task</th>
                    <th>Since</th>
                    <th>Last heartbeat</th>
                    <th>Ends</th>
                  </tr>
                </thead>
                <tbody>
                  {o.leases.map((l) => (
                    <tr key={l.id}>
                      <td>{l.worker}</td>
                      <td>
                        <TaskLink id={l.task} title={l.title} />
                      </td>
                      <td>{relative(l.issued_at, now.value)}</td>
                      <td>{relative(l.heartbeat_at, now.value)}</td>
                      <td>{relative(l.expires_at, now.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
      <ForecastPanel of={flowOf} />
      <FlowPanel of={flowOf} />
      {rolesGive(current.value?.roles ?? [], "events:read") && <Workers />}
      <Tasks />
    </>
  );
}

/** Everyone who has asked for work, for those who may see the record. */
function Workers() {
  const workers = useList<ReplyOf<"list_workers">["workers"][number]>();
  const { say, message } = useMessage();
  const from = async (after?: string) => {
    const reply = await client.value.call("list_workers", { organization: org.value, ...present({ after }) });
    return { items: reply.workers, next: reply.next };
  };
  useEffect(() => {
    void attempt(say, () => workers.show(pagesOf(from)));
  }, []);
  const now = Date.now();
  return (
    <section class="panel">
      <h2>Workers</h2>
      {message}
      {workers.items.value.length === 0 ? (
        <p class="quiet">Nobody has asked for work yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Worker</th>
              <th>Last asked</th>
              <th>Offers</th>
              <th>Holds</th>
              <th>Done</th>
              <th>Failed</th>
              <th>Expired</th>
            </tr>
          </thead>
          <tbody>
            {workers.items.value.map((w) => (
              <tr key={w.worker}>
                <td>{w.worker}</td>
                <td>{relative(w.asked_at, now)}</td>
                <td>{w.said.capabilities?.join(", ")}</td>
                <td>{w.holding}</td>
                <td>{w.attempts.done + w.attempts.decomposed}</td>
                <td>{w.attempts.failed}</td>
                <td>{w.attempts.expired}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {workers.more}
    </section>
  );
}

function Tasks() {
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
      <h2>Tasks</h2>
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
        <table>
          <thead>
            <tr>
              <th>Task</th>
              <th>State</th>
              <th>Queue</th>
              <th>Needs</th>
              <th>Importance</th>
              <th>Waiting for</th>
              <th>Reported</th>
            </tr>
          </thead>
          <tbody>
            {tasks.items.value.map((t) => (
              <tr key={t.id}>
                <td>
                  <TaskLink {...t} />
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
          </tbody>
        </table>
      )}
      {tasks.more}
    </section>
  );
}
