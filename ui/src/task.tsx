// One task (PLAN §8.1): what it says, why it is or is not ready, what was noted and tried, and what
// may be done to it. The server decides who may: the page offers changes to those whose role can report.
import { useSignal } from "@preact/signals";
import { IMPORTANCE, isSatisfied, list, rolesGive, type InputOf, type ReplyOf } from "@todospace/spec";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { attempt, num, relative } from "./forms.ts";
import { useMessage } from "./parts.tsx";
import { go, linkTo } from "./route.ts";
import { client, current, org } from "./session.ts";

type Task = ReplyOf<"get_task">;
type Shown = { task: Task; why: ReplyOf<"explain_task">; notes: ReplyOf<"list_notes">; attempts: ReplyOf<"list_attempts"> };
/** Make a change, say what it did or why it did not, and show the task as it now is. */
type Change = (what: () => Promise<string>) => Promise<void>;

export function TaskPage({ id }: { id: string }) {
  const shown = useSignal<Shown | null>(null);
  const { say, message } = useMessage();
  const call = { organization: org.value, task: id };

  const load = async () => {
    const [task, why, notes, attempts] = await Promise.all([
      client.value.call("get_task", call),
      client.value.call("explain_task", call),
      client.value.call("list_notes", call),
      client.value.call("list_attempts", call),
    ]);
    shown.value = { task, why, notes, attempts };
  };
  const change: Change = (what) =>
    attempt(say, async () => {
      const done = await what();
      await load();
      say(done);
    });
  useEffect(() => {
    void attempt(say, load);
  }, []);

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
          <WaitsFor task={s.task} why={s.why} may={may} change={change} />
          <Notes shown={s.notes} task={id} may={may} change={change} />
          <Attempts {...s.attempts} />
          {may && (isSatisfied(s.task.state) ? <End key="reopen" task={s.task} change={change} /> : <Edit key="edit" task={s.task} change={change} />)}
          {may && !isSatisfied(s.task.state) && <End key="cancel" task={s.task} change={change} />}
        </>
      )}
    </>
  );
}

/** A task's title, which opens its page. */
export function TaskLink({ id, title }: { id: string; title: string }) {
  return (
    <a
      href={linkTo("/manage", id)}
      onClick={(e) => {
        e.preventDefault();
        go("/manage", id);
      }}
    >
      {title}
    </a>
  );
}

const Fact = ({ name, children }: { name: string; children: ComponentChildren }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

function About({ task: t, why }: Shown) {
  const now = Date.now();
  return (
    <article class="panel lease">
      <h1>{t.title}</h1>
      <p class="meta">
        {t.view ?? t.state}: {why.because}.
      </p>
      {t.body && <p class="body">{t.body}</p>}
      <dl class="facts">
        <Fact name="Queue">{t.queue}</Fact>
        {t.needs.length > 0 && <Fact name="Needs">{t.needs.join(", ")}</Fact>}
        <Fact name="Importance">{t.importance}</Fact>
        {t.due !== null && <Fact name="Due">{relative(t.due, now)}</Fact>}
        {t.not_before !== null && <Fact name="Not before">{relative(t.not_before, now)}</Fact>}
        {t.est && <Fact name="Estimate">{t.est.p50_h} h</Fact>}
        {t.tags.length > 0 && <Fact name="Tags">{t.tags.join(", ")}</Fact>}
        {why.score && <Fact name="Its place in the order">{why.score.why}</Fact>}
        {t.parent !== null && (
          <Fact name="Part of">
            <TaskLink id={t.parent} title={t.parent} />
          </Fact>
        )}
        {t.related_to !== null && (
          <Fact name="Found during">
            <TaskLink id={t.related_to} title={t.related_to} />
          </Fact>
        )}
        {t.external && (
          <Fact name="From">
            {t.external.source} {t.external.id}
          </Fact>
        )}
        <Fact name="Reported">
          {relative(t.created_at, now)} by {t.reported_by}
        </Fact>
        <Fact name="Id">
          <span class="id">{t.id}</span>
        </Fact>
      </dl>
    </article>
  );
}

function WaitsFor({ task, why, may, change }: { task: Task; why: Shown["why"]; may: boolean; change: Change }) {
  const after = useSignal("");
  const call = { organization: org.value, task: task.id };
  const canChange = may && !isSatisfied(task.state);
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
            </li>
          ))}
        </ul>
      ) : (
        <p class="quiet">Nothing unfinished.</p>
      )}
      {canChange && (
        <form class="fields" onSubmit={add}>
          <label>
            Another task <input required value={after.value} onInput={(e) => (after.value = e.currentTarget.value)} placeholder="task id" />
          </label>
          <button>Wait for it</button>
        </form>
      )}
    </section>
  );
}

/** Links given as evidence. Only a web address is made a link to follow. */
const Evidence = ({ items }: { items: ReplyOf<"list_notes">["notes"][number]["evidence"] }) => (
  <>
    {items.map(({ kind, ref }) => (
      <div key={`${kind} ${ref}`}>
        {kind} {/^https?:\/\//i.test(ref) ? <a href={ref} rel="noreferrer">{ref}</a> : ref}
      </div>
    ))}
  </>
);

function Notes({ shown, task, may, change }: { shown: Shown["notes"]; task: string; may: boolean; change: Change }) {
  const text = useSignal("");
  const now = Date.now();
  const add = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      await client.value.call("add_note", { organization: org.value, task, text: text.value });
      text.value = "";
      return "Noted.";
    });
  };
  return (
    <section class="panel">
      <h2>Notes</h2>
      {shown.notes.length === 0 && <p class="quiet">None yet.</p>}
      {shown.notes.map((n) => (
        <article key={n.id} class="note">
          <p class="quiet">
            {n.by}, {relative(n.at, now)}
          </p>
          <p class="body">{n.text}</p>
          <Evidence items={n.evidence} />
        </article>
      ))}
      {shown.next !== null && <p class="quiet">Older notes are not shown.</p>}
      {may && (
        <form onSubmit={add}>
          <label class="wide">
            Add a note <textarea required rows={2} value={text.value} onInput={(e) => (text.value = e.currentTarget.value)} />
          </label>
          <button>Add</button>
        </form>
      )}
    </section>
  );
}

function Attempts({ attempts, next }: Shown["attempts"]) {
  const now = Date.now();
  if (attempts.length === 0) return null;
  return (
    <section class="panel">
      <h2>Attempts</h2>
      <table>
        <thead>
          <tr>
            <th>Worker</th>
            <th>Began</th>
            <th>Ended</th>
            <th>What they said</th>
          </tr>
        </thead>
        <tbody>
          {attempts.map((a) => (
            <tr key={a.number}>
              <td>{a.worker}</td>
              <td>{relative(a.started_at, now)}</td>
              <td>{a.outcome ?? "under way"}</td>
              <td>
                {a.failure && (
                  <div>
                    {a.failure.class.replaceAll("_", " ")}
                    {a.failure.detail !== undefined && `: ${a.failure.detail}`}
                  </div>
                )}
                {a.notes !== null && <div class="body">{a.notes}</div>}
                <Evidence items={a.evidence} />
                {a.late_report && (
                  <details>
                    <summary>Reported too late, {relative(a.late_report.at, now)}</summary>
                    <pre>{JSON.stringify(a.late_report.report, null, 2)}</pre>
                  </details>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {next !== null && <p class="quiet">Older attempts are not shown.</p>}
    </section>
  );
}

/** Cancel an unfinished task, or reopen a finished one. */
function End({ task, change }: { task: Task; change: Change }) {
  const reason = useSignal("");
  const finished = isSatisfied(task.state);
  const submit = async (e: Event) => {
    e.preventDefault();
    const input = { organization: org.value, task: task.id, ...(reason.value.trim() === "" ? {} : { reason: reason.value.trim() }) };
    await change(async () => {
      if (finished) {
        const { reopened } = await client.value.call("reopen_task", input);
        return reopened.length > 1 ? `Reopened, with ${String(reopened.length - 1)} it is a part of.` : "Reopened.";
      }
      const { cancelled } = await client.value.call("cancel_task", input);
      return cancelled.length > 1 ? `Cancelled, with ${String(cancelled.length - 1)} of its parts.` : "Cancelled.";
    });
  };
  const verb = finished ? "Reopen" : "Cancel";
  return (
    <form class="panel" onSubmit={submit}>
      <h2>{verb} this task</h2>
      <p class="quiet">{finished ? "What waited for it waits again." : "Its unfinished parts are cancelled too, whoever holds it loses it, and what waits for it goes on."}</p>
      <div class="fields">
        <label>
          Why <input value={reason.value} onInput={(e) => (reason.value = e.currentTarget.value)} />
        </label>
        <button>{verb} it</button>
      </div>
    </form>
  );
}

function Edit({ task, change }: { task: Task; change: Change }) {
  const title = useSignal(task.title);
  const body = useSignal(task.body);
  const queue = useSignal(task.queue);
  const needs = useSignal(task.needs.join(", "));
  const importance = useSignal(String(task.importance));
  const tags = useSignal(task.tags.join(", "));
  const save = async (e: Event) => {
    e.preventDefault();
    const as: Omit<InputOf<"edit_task">, "organization" | "task"> = {
      title: title.value.trim(),
      body: body.value,
      queue: queue.value.trim(),
      needs: list(needs.value),
      importance: num(importance.value) ?? task.importance,
      tags: list(tags.value),
    };
    await change(async () => {
      await client.value.call("edit_task", { organization: org.value, task: task.id, ...as });
      return "Saved.";
    });
  };
  return (
    <form class="panel" onSubmit={save}>
      <h2>Edit</h2>
      <label class="wide">
        Title <input required maxLength={200} value={title.value} onInput={(e) => (title.value = e.currentTarget.value)} />
      </label>
      <label class="wide">
        Details <textarea rows={4} value={body.value} onInput={(e) => (body.value = e.currentTarget.value)} />
      </label>
      <div class="fields">
        <label>
          Queue <input required value={queue.value} onInput={(e) => (queue.value = e.currentTarget.value)} />
        </label>
        <label>
          Needs <input value={needs.value} onInput={(e) => (needs.value = e.currentTarget.value)} />
        </label>
        <label>
          Importance <input type="number" min={IMPORTANCE.min} max={IMPORTANCE.max} value={importance.value} onInput={(e) => (importance.value = e.currentTarget.value)} />
        </label>
        <label>
          Tags <input value={tags.value} onInput={(e) => (tags.value = e.currentTarget.value)} />
        </label>
      </div>
      <button>Save</button>
    </form>
  );
}
