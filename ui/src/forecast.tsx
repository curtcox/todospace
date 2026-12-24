// When work will be done (PLAN §4.2): the times, the tasks that drive the end, and what is left out.
import { useSignal, type ReadonlySignal } from "@preact/signals";
import { FORECAST_TIMES, keysOf, type ForecastReply } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import type { FlowOf } from "./flow.tsx";
import { attempt, durationText } from "./forms.ts";
import { TaskLink, useMessage } from "./parts.tsx";
import { client, org } from "./session.ts";

const timeText = (time: string | null): string => (time === null ? "over ten years from now" : new Date(time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }));

/** Worked out when asked for, since each is charged for. */
export function ForecastPanel({ of }: { of: ReadonlySignal<FlowOf> }) {
  const forecast = useSignal<ForecastReply | null>(null);
  const busy = useSignal(false);
  const { say, message } = useMessage();
  // What was said of other work is not about this.
  useEffect(() => {
    forecast.value = null;
  }, [of.value]);
  const ask = async () => {
    const which = of.value;
    busy.value = true;
    await attempt(say, async () => {
      const reply = await client.value.call("forecast", { ...which, organization: org.value });
      if (of.value === which) forecast.value = reply;
      say("");
    });
    busy.value = false;
  };
  const f = forecast.value;
  return (
    <section class="panel">
      <h2>When it will be done</h2>
      <p class="quiet">Plays out the rest of the work many times, with the workers who are about, as fast as they went lately. Work not yet reported is not in it.</p>
      <button type="button" disabled={busy.value} onClick={() => void ask()}>
        Forecast
      </button>
      {message}
      {f && (
        <>
          {f.done_by === null ? (
            <p>{f.left_out === 0 ? "Nothing is left to do." : "Nobody can say when."}</p>
          ) : (
            <dl class="facts">
              {keysOf(FORECAST_TIMES).map((key) => (
                <div key={key}>
                  <dt>{FORECAST_TIMES[key]}</dt>
                  <dd>{timeText(f.done_by?.[key] ?? null)}</dd>
                </div>
              ))}
            </dl>
          )}
          {f.notes.length > 0 && (
            <ul>
              {f.notes.map((n) => (
                <li key={n.text}>{n.text}.</li>
              ))}
            </ul>
          )}
          {f.chain.length > 0 && (
            <>
              <h3 class="sub">What drives the end</h3>
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>State</th>
                    <th>How often</th>
                    <th>Waits for a worker</th>
                    <th>Takes</th>
                  </tr>
                </thead>
                <tbody>
                  {f.chain.map((c) => (
                    <tr key={c.task}>
                      <td>
                        <TaskLink id={c.task} title={c.title} />
                      </td>
                      <td>{c.state}</td>
                      <td>{Math.round(c.share * 100)}%</td>
                      <td>{durationText(c.waits_h)}</td>
                      <td>{durationText(c.takes_h)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </section>
  );
}
