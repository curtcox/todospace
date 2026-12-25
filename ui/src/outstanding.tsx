// What is outstanding (PLAN §4.1): get_outstanding, as panels of the manager page.
import { OPEN_VIEWS, type Outstanding } from "@todospace/spec";
import { effortText, relative } from "./forms.ts";
import { Table, TaskLink } from "./parts.tsx";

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
      <Table head={["What", "State", "Waiting for it", "Work waiting"]}>
        {all.map((b) => (
          <tr key={b.key}>
            <td>{b.what}</td>
            <td>{b.state}</td>
            <td>{b.holds_up}</td>
            <td>{effortText(b.effort)}</td>
          </tr>
        ))}
      </Table>
    </section>
  );
}

/** How much there is in each state and queue, what holds it up, and who holds what. */
export function OutstandingPanels({ of: o, now }: { of: Outstanding; now: number }) {
  return (
    <>
      <section class="panel">
        <h2>Outstanding</h2>
        {o.paused && (
          <p>
            Paused by {o.paused.by} {relative(o.paused.at, now)}, so no new work is given out{o.paused.reason === null ? "" : `: ${o.paused.reason}`}.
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
          <Table head={["Queue", "Open", "Ready", "Work"]}>
            {o.by_queue.map((q) => (
              <tr key={q.queue}>
                <td>{q.queue}</td>
                <td>{q.open}</td>
                <td>{q.ready}</td>
                <td>{effortText(q.effort)}</td>
              </tr>
            ))}
          </Table>
        )}
      </section>
      <Blockers of={o} />
      <section class="panel">
        <h2>Who holds what</h2>
        {o.leases.length === 0 ? (
          <p class="quiet">Nobody holds a lease.</p>
        ) : (
          <Table head={["Worker", "Task", "Since", "Last heartbeat", "Ends"]}>
            {o.leases.map((l) => (
              <tr key={l.id}>
                <td>{l.worker}</td>
                <td>
                  <TaskLink id={l.task} title={l.title} />
                </td>
                <td>{relative(l.issued_at, now)}</td>
                <td>{relative(l.heartbeat_at, now)}</td>
                <td>{relative(l.expires_at, now)}</td>
              </tr>
            ))}
          </Table>
        )}
      </section>
    </>
  );
}
