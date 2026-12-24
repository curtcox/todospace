// Work coming in and going out, for managers (PLAN §4.1): get_flow as two lines, what came and what
// went, with what is unfinished between them; how long tasks take; and the days as a table.
import { useSignal, type ReadonlySignal } from "@preact/signals";
import { FLOW_DAYS, type Flow, type InputOf } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { axisTop, cumulative } from "./chart.ts";
import { attempt, capabilitiesText } from "./forms.ts";
import { useMessage } from "./parts.tsx";
import { client, org } from "./session.ts";

const RANGES = [7, FLOW_DAYS.default, FLOW_DAYS.max];
const SIZE = { width: 640, height: 200, left: 44, right: 12, top: 10, bottom: 24 } as const;
const LINES = [
  { key: "came", label: "to do so far" },
  { key: "went", label: "done or cancelled so far" },
] as const;

function Chart({ days }: { days: Flow["days"] }) {
  const at = useSignal<number | null>(null);
  const points = cumulative(days);
  const top = axisTop(Math.max(...points.map((p) => p.came)));
  const last = points.length - 1;
  const x = (i: number) => SIZE.left + (last === 0 ? 0 : (i / last) * (SIZE.width - SIZE.left - SIZE.right));
  const y = (n: number) => SIZE.height - SIZE.bottom - (n / top) * (SIZE.height - SIZE.top - SIZE.bottom);
  const line = (key: "came" | "went") => points.map((p, i) => `${String(x(i))},${String(y(p[key]))}`).join(" ");
  const look = (i: number) => {
    at.value = Math.min(last, Math.max(0, i));
  };
  const i = at.value === null ? null : Math.min(last, at.value);
  const [day, point] = i === null ? [] : [days[i], points[i]];
  return (
    <div class="chart">
      <p class="legend">
        {LINES.map(({ key, label }) => (
          <span key={key}>
            <i class={key} /> {label}
          </span>
        ))}
      </p>
      <svg
        viewBox={`0 0 ${String(SIZE.width)} ${String(SIZE.height)}`}
        role="img"
        tabIndex={0}
        aria-label="Tasks to do and tasks finished, day by day; the table below has the numbers"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          look(Math.round((((e.clientX - box.left) / box.width) * SIZE.width - x(0)) / Math.max(1, (x(last) - x(0)) / Math.max(1, last))));
        }}
        onPointerLeave={() => {
          at.value = null;
        }}
        onFocus={() => {
          look(last);
        }}
        onBlur={() => {
          at.value = null;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") look((i ?? last) - 1);
          if (e.key === "ArrowRight") look((i ?? last) + 1);
        }}
      >
        {[0, top / 2, top].map((n) => (
          <g key={n}>
            <line class="grid" x1={SIZE.left} x2={SIZE.width - SIZE.right} y1={y(n)} y2={y(n)} />
            <text x={SIZE.left - 6} y={y(n) + 4} text-anchor="end">
              {n.toLocaleString()}
            </text>
          </g>
        ))}
        <text x={SIZE.left} y={SIZE.height - 6}>
          {days[0]?.day}
        </text>
        <text x={SIZE.width - SIZE.right} y={SIZE.height - 6} text-anchor="end">
          {days[last]?.day}
        </text>
        {i !== null && <line class="cross" x1={x(i)} x2={x(i)} y1={SIZE.top} y2={SIZE.height - SIZE.bottom} />}
        {LINES.map(({ key }) => (
          <g key={key} class={key}>
            <polyline points={line(key)} />
            {points.map((p, n) => (n === (i ?? last) ? <circle key={p.day} cx={x(n)} cy={y(p[key])} r={4} /> : null))}
          </g>
        ))}
      </svg>
      <p class="readout">
        {day && point ? (
          <>
            {day.day}: <b>{point.came}</b> to do so far, <b>{point.went}</b> done or cancelled so far, <b>{day.unfinished}</b> unfinished, <b>{day.in_progress}</b> in progress
          </>
        ) : (
          "Between the lines is what was unfinished. Point at a day for its numbers."
        )}
      </p>
    </div>
  );
}

const tookText = (took: Flow["lead_h"]) => (took === null ? "none done" : `half within ${String(took.p50)} h, 85% within ${String(took.p85)} h, 95% within ${String(took.p95)} h`);

/** Which tasks a manager asks about, as get_flow takes it. */
export type FlowOf = Omit<InputOf<"get_flow">, "organization" | "days">;

export function FlowPanel({ of }: { of: ReadonlySignal<FlowOf> }) {
  const days = useSignal<number>(FLOW_DAYS.default);
  const flow = useSignal<Flow | null>(null);
  const { say, message } = useMessage();
  useEffect(() => {
    const [asked, which] = [days.value, of.value];
    void attempt(say, async () => {
      const reply = await client.value.call("get_flow", { ...which, organization: org.value, days: asked });
      if (days.value === asked && of.value === which) flow.value = reply;
    });
  }, [days.value, of.value]);
  const f = flow.value;
  return (
    <section class="panel">
      <h2>Flow</h2>
      <div class="fields">
        <label>
          Over
          <select
            value={String(days.value)}
            onChange={(e) => {
              days.value = Number(e.currentTarget.value);
            }}
          >
            {RANGES.map((n) => (
              <option key={n} value={String(n)}>
                {n} days
              </option>
            ))}
          </select>
        </label>
      </div>
      {message}
      {f && (
        <>
          <Chart days={f.days} />
          <dl class="facts">
            <div>
              <dt>From report to done</dt>
              <dd>{tookText(f.lead_h)}</dd>
            </div>
            <div>
              <dt>From first taken to done</dt>
              <dd>{tookText(f.cycle_h)}</dd>
            </div>
            {f.by_needs.length > 0 && (
              <div>
                <dt>Done by workers, by needs</dt>
                <dd>{f.by_needs.map((n) => `${capabilitiesText(n.needs)}: ${String(n.done)}`).join("; ")}</dd>
              </div>
            )}
          </dl>
          <details>
            <summary>Day by day</summary>
            <table>
              <thead>
                <tr>
                  <th>Day (UTC)</th>
                  <th>Reported</th>
                  <th>Reopened</th>
                  <th>Done</th>
                  <th>Cancelled</th>
                  <th>Unfinished</th>
                  <th>In progress</th>
                </tr>
              </thead>
              <tbody>
                {[...f.days].reverse().map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td>{d.reported}</td>
                    <td>{d.reopened}</td>
                    <td>{d.done}</td>
                    <td>{d.cancelled}</td>
                    <td>{d.unfinished}</td>
                    <td>{d.in_progress}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
