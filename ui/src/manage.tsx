// A basic manager view (PLAN §8.1): what is outstanding, who holds what, and the tasks, filtered.
// The full dashboard (flow, forecasts, alerts) waits for ^outstanding and the forecast tasks.
import { useSignal } from "@preact/signals";
import { LIST_LIMITS, OPEN_VIEWS, TASK_STATES, rolesGive, type InputOf, type Outstanding, type ReplyOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { attempt, present, relative } from "./forms.ts";
import { useMessage } from "./parts.tsx";
import { opened } from "./route.ts";
import { client, current, org } from "./session.ts";
import { TaskLink, TaskPage } from "./task.tsx";

const REFRESH_MS = 15_000;
type Listed = ReplyOf<"list_tasks">["tasks"][number];

export function Manage() {
  return opened.value === null ? <Overview /> : <TaskPage key={opened.value} id={opened.value} />;
}

function Overview() {
  const outstanding = useSignal<Outstanding | null>(null);
  const { say, message } = useMessage();
  const now = useSignal(Date.now());

  const load = async () => {
    await attempt(say, async () => {
      outstanding.value = await client.value.call("get_outstanding", { organization: org.value });
      now.value = Date.now();
      say("");
    });
  };
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => {
      clearInterval(t);
    };
  }, []);

  const o = outstanding.value;
  return (
    <>
      {message}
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
            </dl>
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
                  </tr>
                </thead>
                <tbody>
                  {o.by_queue.map((q) => (
                    <tr key={q.queue}>
                      <td>{q.queue}</td>
                      <td>{q.open}</td>
                      <td>{q.ready}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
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
      {rolesGive(current.value?.roles ?? [], "events:read") && <Workers />}
      <Tasks />
    </>
  );
}

/** Everyone who has asked for work, for those who may see the record. */
function Workers() {
  const workers = useSignal<ReplyOf<"list_workers">["workers"]>([]);
  const next = useSignal<string | null>(null);
  const { say, message } = useMessage();
  const load = (after?: string) =>
    attempt(say, async () => {
      const reply = await client.value.call("list_workers", { organization: org.value, ...present({ after }) });
      workers.value = after === undefined ? reply.workers : [...workers.value, ...reply.workers];
      next.value = reply.next;
    });
  useEffect(() => {
    void load();
  }, []);
  const now = Date.now();
  return (
    <section class="panel">
      <h2>Workers</h2>
      {message}
      {workers.value.length === 0 ? (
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
            {workers.value.map((w) => (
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
      {next.value !== null && (
        <button type="button" class="quiet" onClick={() => void load(next.value ?? undefined)}>
          More
        </button>
      )}
    </section>
  );
}

function Tasks() {
  const state = useSignal("");
  const view = useSignal("");
  const queue = useSignal("");
  const tasks = useSignal<Listed[]>([]);
  /** What asks for the page after those listed: the filter they were listed by, whatever the form says since. */
  const next = useSignal<InputOf<"list_tasks"> | null>(null);
  const words = useSignal("");
  const { say, message } = useMessage();

  const list = async (asked: InputOf<"list_tasks">) => {
    await attempt(say, async () => {
      const reply = await client.value.call("list_tasks", asked);
      tasks.value = asked.after === undefined ? reply.tasks : [...tasks.value, ...reply.tasks];
      next.value = reply.next === null ? null : { ...asked, after: reply.next };
      say("");
    });
  };
  const search = () =>
    attempt(say, async () => {
      const found = present({ state: TASK_STATES.find((s) => s === state.value), queue: queue.value.trim() });
      tasks.value = (await client.value.call("search_tasks", { organization: org.value, text: words.value.trim(), ...found })).tasks;
      next.value = null;
      say("");
    });
  const load = () =>
    list({
      organization: org.value,
      limit: LIST_LIMITS.default,
      ...present({
        state: TASK_STATES.find((s) => s === state.value),
        view: OPEN_VIEWS.find((v) => v === view.value),
        queue: queue.value.trim(),
      }),
    });
  useEffect(() => {
    void load();
  }, []);

  const filter = (e: Event) => {
    e.preventDefault();
    void (words.value.trim() === "" ? load() : search());
  };
  const now = Date.now();

  return (
    <section class="panel">
      <h2>Tasks</h2>
      <form class="fields" onSubmit={filter}>
        <label>
          Words <input type="search" maxLength={200} value={words.value} onInput={(e) => (words.value = e.currentTarget.value)} placeholder="any" />
        </label>
        <label>
          State
          <select value={state.value} onChange={(e) => (state.value = e.currentTarget.value)}>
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
          Queue <input value={queue.value} onInput={(e) => (queue.value = e.currentTarget.value)} placeholder="any" />
        </label>
        <button>Show</button>
      </form>
      {message}
      {tasks.value.length === 0 ? (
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
            {tasks.value.map((t) => (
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
      {next.value && (
        <button type="button" class="quiet" onClick={() => next.value && void list(next.value)}>
          More
        </button>
      )}
    </section>
  );
}
