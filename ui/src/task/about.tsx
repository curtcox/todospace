// What a task says, and why it is or is not ready.
import type { ComponentChildren } from "preact";
import { relative } from "../forms.ts";
import { TaskLink } from "../parts.tsx";
import type { Shown } from "./shown.ts";

const Fact = ({ name, children }: { name: string; children: ComponentChildren }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

export function About({ task: t, why }: Shown) {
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
        {t.every !== null && <Fact name="Repeats every">{t.every}</Fact>}
        {t.next !== null && (
          <Fact name="The one after it">
            <TaskLink id={t.next} title={t.next} />
          </Fact>
        )}
        {t.est && <Fact name="Estimate">{t.est.p50_h} h</Fact>}
        {t.asks && <Fact name="Asks for">{t.asks.choices ? `one of: ${t.asks.choices.join("; ")}` : "an answer in words"}</Fact>}
        {t.tags.length > 0 && <Fact name="Tags">{t.tags.join(", ")}</Fact>}
        {why.score && <Fact name="Its place in the order">{why.score.why}</Fact>}
        {t.parent !== null && (
          <Fact name="Part of">
            <TaskLink id={t.parent} title={t.parent} />
          </Fact>
        )}
        {t.related_to !== null && (
          <Fact name={t.origin === null ? "Found during" : `Added by the system (${t.origin}) for`}>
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
          {t.by_outsider && ", who is no member"}
        </Fact>
        <Fact name="Id">
          <span class="id">{t.id}</span>
        </Fact>
      </dl>
    </article>
  );
}
