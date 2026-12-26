// A public organization, for anyone who has its address (PLAN §2.5): the copy of its tasks kept for
// visitors and, for those signed in, reporting work to it and what became of what they reported.
import { useSignal } from "@preact/signals";
import { LONGEST, PRICES, PUBLIC_PAGE_HOLDS, dollars, type OpenView, type PublicPage, type PublicTask, type ReplyOf } from "@todospace/spec";
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { attempt, pagesOf, present, relative } from "./forms.ts";
import { Table, typed, useList, useMessage } from "./parts.tsx";
import { go } from "./route.ts";
import { choose, client, organizations, signedIn } from "./session.ts";

type Shown = ReplyOf<"get_public_page">;
type Mine = ReplyOf<"list_tasks">["tasks"][number];

/** signIn: what lets someone sign in, shown to those who have not. */
export function PublicOrganization({ id, signIn }: { id: string; signIn: ComponentChildren }) {
  const shown = useSignal<Shown | null>(null);
  const { say, message } = useMessage();
  useEffect(() => {
    void attempt(say, async () => {
      shown.value = await client.value.call("get_public_page", { organization: id });
    });
  }, [id]);
  if (shown.value === null) return message;
  const { name, page } = shown.value;
  const member = organizations.value.find((o) => o.id === id);
  return (
    <>
      <section class="panel">
        <h1>{name}</h1>
        {page === null ? <p>This has only just been made public. Look again in a minute.</p> : <Totals page={page} />}
        {member && (
          <p>
            You belong to it.{" "}
            <button type="button" onClick={() => { choose(member); go("/"); }}>
              Work in it
            </button>
          </p>
        )}
      </section>
      {page && !member && page.takes_reports.length > 0 && (signedIn.value ? <Report id={id} queues={page.takes_reports} /> : <><p>To report work to it, sign in.</p>{signIn}</>)}
      {signedIn.value && !member && <Reported id={id} />}
      {page && (
        <>
          <Listed title="To be done" tasks={page.unfinished} />
          <Listed title="Done lately" tasks={page.finished} />
        </>
      )}
    </>
  );
}

function Totals({ page: { totals, done_by, made_at } }: { page: PublicPage }) {
  return (
    <>
      <p>
        {totals.open} to be done, {totals.leased} being done, {totals.decomposed} split into parts, {totals.done_lately} done in the last {PUBLIC_PAGE_HOLDS.days} days.
        {done_by?.p50 && ` As it goes now, all of it is as likely as not to be done ${relative(done_by.p50, Date.now())}.`}
      </p>
      <p class="quiet">As it was {relative(made_at, Date.now())}.</p>
    </>
  );
}

/** How a task's state reads to someone who does not work here. */
const VIEWS: Record<OpenView, string> = { ready: "to be done", blocked: "waits for others", later: "to start later" };
const STATES: Record<Exclude<PublicTask["state"], "open">, string> = { leased: "being done", decomposed: "split into parts", done: "is done" };
const stateText = ({ state, view }: PublicTask): string => (state === "open" ? VIEWS[view ?? "ready"] : STATES[state]);

function Listed({ title, tasks }: { title: string; tasks: readonly PublicTask[] }) {
  const here = new Map(tasks.map((t) => [t.id, t.title]));
  return (
    <section class="panel">
      <h2>{title}</h2>
      {tasks.length === 0 && <p class="quiet">Nothing.</p>}
      {tasks.map((t) => (
        <article key={t.id} id={t.id} class="note">
          <h3>{t.title}</h3>
          <p class="quiet">
            {stateText(t)}
            {t.done_at && ` ${relative(t.done_at, Date.now())}`}, in {t.queue}
            {t.after.length > 0 && ", after "}
            {t.after.map((a, i) => (
              <span key={a}>
                {i > 0 && ", "}
                {here.has(a) ? <a href={`#${a}`}>{here.get(a)}</a> : <span class="id">{a}</span>}
              </span>
            ))}
          </p>
          {t.body && <p class="body">{t.body}</p>}
          {t.cut && <p class="quiet">Its text is too long to show here.</p>}
        </article>
      ))}
    </section>
  );
}

function Report({ id, queues }: { id: string; queues: readonly string[] }) {
  const title = useSignal("");
  const body = useSignal("");
  const queue = useSignal(queues[0] ?? "");
  const { say, message } = useMessage();
  const report = (e: Event) => {
    e.preventDefault();
    void attempt(say, async () => {
      const task = { title: title.value.trim(), queue: queue.value, ...present({ body: body.value }) };
      await client.value.call("report_needed", { organization: id, tasks: [task] });
      title.value = body.value = "";
      say(`Reported “${task.title}”. Someone there is to accept it, and it is shown here once they have.`);
    });
  };
  return (
    <form class="panel" onSubmit={report}>
      <h2>Report work that needs doing</h2>
      <p>Anyone may read what you write once it is accepted: leave out what is private. It costs you about {dollars(PRICES.write_call.microdollars + PRICES.task_report.microdollars)}, from what you allow todospace to spend.</p>
      <label class="wide">
        Title <input required maxLength={LONGEST.title} {...typed(title)} />
      </label>
      <label class="wide">
        Details <textarea rows={3} {...typed(body)} />
      </label>
      <div class="fields">
        <label>
          Queue
          <select {...typed(queue)}>
            {queues.map((q) => (
              <option key={q}>{q}</option>
            ))}
          </select>
        </label>
        <button>Report</button>
      </div>
      {message}
    </form>
  );
}

/** Asked for only when they want it, since each look costs them a little. */
function Reported({ id }: { id: string }) {
  const mine = useList<Mine>();
  const asked = useSignal(false);
  const { say, message } = useMessage();
  const load = async () => {
    await mine.show(
      pagesOf(async (after?: string) => {
        const reply = await client.value.call("list_tasks", { organization: id, ...present({ after }) });
        return { items: reply.tasks, next: reply.next };
      }),
    );
    asked.value = true;
  };
  const cancel = (t: Mine) =>
    attempt(say, async () => {
      await client.value.call("cancel_task", { organization: id, task: t.id });
      await load();
      say(`Cancelled “${t.title}”.`);
    });
  return (
    <section class="panel">
      <h2>What you reported</h2>
      <button type="button" class="quiet" onClick={() => void attempt(say, load)}>
        Show it
      </button>
      {message}
      {asked.value && mine.items.value.length === 0 && <p class="quiet">Nothing yet.</p>}
      {mine.items.value.length > 0 && (
        <Table>
          {mine.items.value.map((t) => (
            <tr key={t.id}>
              <td>{t.title}</td>
              <td>{t.state === "reported" ? "waits to be accepted" : t.state}</td>
              <td>
                {t.state === "reported" && (
                  <button type="button" class="quiet" onClick={() => void cancel(t)}>
                    Cancel
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {mine.more}
    </section>
  );
}
