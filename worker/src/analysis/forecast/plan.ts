// What each run of a forecast starts from (PLAN §4.2): what each task's hours are drawn from, when it may
// start and its place in the order, and who can do what.
import { HOUR_MS } from "@todospace/spec";
import { LEAST_H, spreadOf } from "../effort.ts";
import { NOBODY, graphOf, type ForecastFacts, type ForecastTask } from "./facts.ts";
import { learn } from "./learn.ts";

/** What a task's hours go by. */
type Basis = "history" | "estimate" | "guess";

interface TaskPlan {
  basis: Basis;
  /** One of these, times this, is how long an attempt takes. */
  hours: ArrayLike<number>;
  times: number;
  /** How likely an attempt is to fail. */
  fails: number;
  /** As the task's own, in hours from now. */
  keys: { from: number; key: number }[];
  from: number;
  due: number | null;
}

/** Times are in hours from now, and tasks and workers are known by their numbers. */
export type Plan = ReturnType<typeof planOf>;

export function planOf(facts: ForecastFacts) {
  const { now, tasks, workers } = facts;
  const graph = graphOf(facts);
  const learned = learn(facts.past);
  const inHours = (ms: number) => (ms - now) / HOUR_MS;
  return { tasks, ...graph, inHours, plans: taskPlans(facts, graph.able, learned, inHours), ...abilities(tasks, workers), ...places(tasks, workers, learned) };
}

function taskPlans({ tasks, default_p50_h }: ForecastFacts, able: ReadonlySet<string>, { ratios, hours, failing }: ReturnType<typeof learn>, inHours: (ms: number) => number): TaskPlan[] {
  const spreads = new Map<string, Float64Array>();
  const spread = (p50: number, p90: number | null) => {
    const key = `${String(p50)} ${String(p90)}`;
    const known = spreads.get(key) ?? spreadOf({ p50, p90 });
    spreads.set(key, known);
    return known;
  };
  return tasks.map((t) => {
    const p50 = t.p50 ?? null;
    const like = (p50 === null ? hours : ratios).like(t);
    return {
      basis: like !== null ? "history" : p50 !== null ? "estimate" : "guess",
      hours: like ?? spread(p50 ?? default_p50_h, p50 === null ? null : (t.p90 ?? null)),
      times: like !== null && p50 !== null ? Math.max(LEAST_H, p50) : 1,
      // One that nobody else could take up again is taken to be done by who has it.
      fails: able.has(t.needs) ? failing(t) : 0,
      keys: t.keys.map(({ from, key }) => ({ from: inHours(from), key })),
      from: t.not_before == null ? 0 : inHours(t.not_before),
      due: t.due == null ? null : inHours(t.due),
    };
  });
}

/** Who can do what, by groups of tasks with the same needs: workers alike in that are taken together, and those who can do the least choose first. */
function abilities(tasks: readonly ForecastTask[], workers: ForecastFacts["workers"]) {
  const groups = [...new Set(tasks.map((t) => t.needs))];
  const kinds = new Map<string, { can: number[]; workers: number[] }>();
  workers.forEach((w, i) => {
    const can = groups.flatMap((needs, g) => (w.can.includes(needs) ? [g] : []));
    const kind = kinds.get(can.join()) ?? { can, workers: [] };
    kind.workers.push(i);
    kinds.set(can.join(), kind);
  });
  const inTurn = [...kinds.values()].filter((k) => k.can.length > 0).sort((a, b) => a.can.length - b.can.length);
  return { groups: groups.length, groupOf: tasks.map((t) => groups.indexOf(t.needs)), kinds: inTurn.map((k) => k.can), kindOf: new Map(inTurn.flatMap((k, n) => k.workers.map((w) => [w, n] as const))) };
}

/** Who holds each task, how many more each worker takes at once, and how long they pause between two. */
function places(tasks: readonly ForecastTask[], workers: ForecastFacts["workers"], { pausesOf, heldAtOnce }: ReturnType<typeof learn>) {
  const numbered = new Map(workers.map((w, i) => [w.id, i]));
  const holding = new Int32Array(workers.length);
  const held = tasks.map((t) => (t.held === undefined ? NOBODY : (numbered.get(t.held.worker) ?? NOBODY)));
  for (const w of held) if (w !== NOBODY) holding[w] = (holding[w] ?? 0) + 1;
  return { held, places: workers.map((w, i) => Math.max(0, Math.max(1, Math.min(w.limit, heldAtOnce(w.id))) - (holding[i] ?? 0))), pauses: workers.map((w) => pausesOf(w.id)) };
}
