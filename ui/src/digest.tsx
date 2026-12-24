// The organization's digests, for managers (PLAN §5.10): what each day came to, as it was then.
import { useSignal } from "@preact/signals";
import { DIGESTS, FORECAST_TIMES, HOUR_MS, OPEN_VIEWS, keysOf, rolesGive, type Digest } from "@todospace/spec";
import { timeText } from "./forms.ts";
import { TaskLink, useChanges } from "./parts.tsx";
import { client, current, org } from "./session.ts";

/** How many of the latest are shown. */
const SHOWN = 7;
const COUNTS = { reported: "tasks reported", done: "tasks done", reopened: "tasks opened again", cancelled: "tasks cancelled", failed: "attempts failed" } as const satisfies Partial<Record<keyof Digest, string>>;

export function DigestPanel() {
  const digests = useSignal<readonly Digest[] | null>(null);
  const { change, message } = useChanges(async () => {
    digests.value = (await client.value.call("list_digests", { organization: org.value, limit: SHOWN })).digests;
  });
  const make = () =>
    change(async () => {
      const { already } = await client.value.call("system_run", { organization: org.value });
      return already ? "There is one already." : "";
    });
  const [latest, ...earlier] = digests.value ?? [];
  const old = latest === undefined || Date.parse(latest.until) <= Date.now() - DIGESTS.every_h * HOUR_MS;
  return (
    <section class="panel">
      <h2>Digest</h2>
      {message}
      {latest && <OneDigest digest={latest} />}
      {digests.value !== null && old && rolesGive(current.value?.roles ?? [], "system:run") && (
        <>
          <p class="quiet">{latest === undefined ? "None yet. " : ""}A daily job can make them; or make one now.</p>
          <button type="button" onClick={() => void make()}>
            Make a digest
          </button>
        </>
      )}
      {digests.value !== null && latest === undefined && !rolesGive(current.value?.roles ?? [], "system:run") && <p class="quiet">None yet.</p>}
      {earlier.map((d) => (
        <details key={d.until}>
          <summary>{timeText(d.until)}</summary>
          <OneDigest digest={d} />
        </details>
      ))}
    </section>
  );
}

function OneDigest({ digest: d }: { digest: Digest }) {
  return (
    <>
      <p class="quiet">
        From {timeText(d.from)} to {timeText(d.until)}
      </p>
      <dl class="counts">
        {keysOf(COUNTS).map((key) => (
          <div key={key}>
            <dt>{COUNTS[key]}</dt>
            <dd>{d[key]}</dd>
          </div>
        ))}
      </dl>
      <p>
        Then open: {OPEN_VIEWS.map((v) => `${String(d.open[v])} ${v}`).join(", ")}; {d.leased} being worked on.
      </p>
      {d.done_by !== null && <p>When the rest will be done, as it was forecast: {keysOf(FORECAST_TIMES).map((key) => `${FORECAST_TIMES[key].toLowerCase()} ${timeText(d.done_by?.[key] ?? null)}`).join("; ")}.</p>}
      <Named title="Done" tasks={d.tasks_done} />
      <Named title="What held up the most" tasks={d.holding_up} />
      {d.alerts.length > 0 && (
        <>
          <h3 class="sub">What was wrong</h3>
          <ul>
            {d.alerts.map((a) => (
              <li key={a.id}>{a.explanation}</li>
            ))}
          </ul>
        </>
      )}
      {d.faults.length > 0 && <p>todospace has lost count of some tasks: tell whoever runs it. {d.faults.join("; ")}.</p>}
    </>
  );
}

function Named({ title, tasks }: { title: string; tasks: readonly { id: string; title: string }[] }) {
  if (tasks.length === 0) return null;
  return (
    <>
      <h3 class="sub">{title}</h3>
      <ul>
        {tasks.map((t) => (
          <li key={t.id}>
            <TaskLink id={t.id} title={t.title} />
          </li>
        ))}
      </ul>
    </>
  );
}
