// What was noted on a task, and what was tried.
import { useSignal } from "@preact/signals";
import type { ReplyOf } from "@todospace/spec";
import { relative } from "../forms.ts";
import { type Change, type List, Table, typed } from "../parts.tsx";
import { client, org } from "../session.ts";

export type Note = ReplyOf<"list_notes">["notes"][number];
export type Attempt = ReplyOf<"list_attempts">["attempts"][number];

/** Links given as evidence. Only a web address is made a link to follow. */
const Evidence = ({ items }: { items: Note["evidence"] }) => (
  <>
    {items.map(({ kind, ref }) => (
      <div key={`${kind} ${ref}`}>
        {kind} {/^https?:\/\//i.test(ref) ? <a href={ref} rel="noreferrer">{ref}</a> : ref}
      </div>
    ))}
  </>
);

export function Notes({ notes, task, may, change }: { notes: List<Note>; task: string; may: boolean; change: Change }) {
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
      {notes.items.value.length === 0 && <p class="quiet">None yet.</p>}
      {notes.items.value.map((n) => (
        <article key={n.id} class="note">
          <p class="quiet">
            {n.by}, {relative(n.at, now)}
          </p>
          <p class="body">{n.text}</p>
          <Evidence items={n.evidence} />
        </article>
      ))}
      {notes.more}
      {may && (
        <form onSubmit={add}>
          <label class="wide">
            Add a note <textarea required rows={2} {...typed(text)} />
          </label>
          <button>Add</button>
        </form>
      )}
    </section>
  );
}

export function Attempts({ attempts }: { attempts: List<Attempt> }) {
  const now = Date.now();
  if (attempts.items.value.length === 0) return null;
  return (
    <section class="panel">
      <h2>Attempts</h2>
      <Table head={["Worker", "Began", "Ended", "What they said"]}>
        {attempts.items.value.map((a) => (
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
      </Table>
      {attempts.more}
    </section>
  );
}
