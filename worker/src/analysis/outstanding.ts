// What is outstanding (PLAN §4.1), as a pure function over the unfinished tasks: how many there are
// and what they take, in groups, and which of them hold up the most.
import { AGES_D, DAY_MS, capabilitiesOf, type OpenView, type Outstanding } from "@todospace/spec";
import { offeredBy } from "./capabilities.ts";
import { Total, drawing } from "./effort.ts";

/** An unfinished task. */
export interface Unfinished {
  id: string;
  /** Its view while it is open; leased; or whole, once it is in parts, which count instead. */
  as: OpenView | "leased" | "whole";
  /** Whether it is among those asked about. */
  asked: boolean;
  parent: string | null;
  queue: string;
  needs: string;
  importance: number;
  created_at: number;
  p50: number | null;
  p90: number | null;
}

/** How many blockers are named, and how many groups by what tasks need. */
const SHOWN = { blockers: 10, needs: 50 } as const;
/** How many tasks are counted as held up by one: past this it is near enough. */
const REACH = 1000;

class Group {
  open = 0;
  ready = 0;
  private readonly total = new Total();
  add(t: Unfinished, hours: Float64Array | null): void {
    this.open++;
    if (t.as === "ready") this.ready++;
    this.total.add(hours);
  }
  get counts() {
    return { open: this.open, ready: this.ready, effort: this.total.effort };
  }
}

/** Groups that come to be as tasks are put in them. */
class Groups<K> extends Map<K, Group> {
  put(key: K, t: Unfinished, hours: Float64Array | null): void {
    let group = this.get(key);
    if (group === undefined) this.set(key, (group = new Group()));
    group.add(t, hours);
  }
  /** Each with its key, by the order given. */
  list(order: (a: [K, Group], b: [K, Group]) => number): (readonly [K, Group["counts"]])[] {
    return [...this].sort(order).map(([key, group]) => [key, group.counts] as const);
  }
}

const by = <T>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

type Blocker = Pick<Outstanding["blockers"][number], "holds_up" | "effort"> & { id: string };

/** What holds up the most: tasks, and what is waited for outside the organization. */
interface Blockers {
  blockers: Blocker[];
  outside: Blocker[];
}

/**
 * The tasks that wait for nothing themselves and hold up the most work, of those asked about: what
 * waits for them directly, through others, or for the whole they are parts of. So too for things
 * outside. waits is each open task and what it still waits for: what is no unfinished task is outside.
 */
function blockersOf(tasks: ReadonlyMap<string, Unfinished>, waits: readonly (readonly [string, string])[]): Blockers {
  const waiting = new Map<string, string[]>();
  for (const [id, after] of waits) {
    const others = waiting.get(after);
    if (others === undefined) waiting.set(after, [id]);
    else others.push(id);
  }
  const heldUp = (id: string): Unfinished[] => {
    const seen = new Set([id]);
    for (const next of seen) {
      if (seen.size > REACH) break;
      for (const other of waiting.get(next) ?? []) seen.add(other);
      const parent = tasks.get(next)?.parent ?? null;
      if (parent !== null) seen.add(parent);
    }
    seen.delete(id);
    return [...seen].flatMap((other) => tasks.get(other) ?? []).filter((t) => t.asked && t.as === "blocked");
  };
  const most = (ids: readonly string[]): Blocker[] =>
    ids
      .map((id) => ({ id, held: heldUp(id) }))
      .filter(({ held }) => held.length > 0)
      .map((b) => ({ ...b, hours: b.held.reduce((sum, h) => sum + (h.p50 ?? 0), 0) }))
      .sort((a, b) => b.hours - a.hours || b.held.length - a.held.length || by(a.id, b.id))
      .slice(0, SHOWN.blockers)
      .map(({ id, held }) => {
        const [total, draw] = [new Total(), drawing()];
        for (const t of held) total.add(draw(t));
        return { id, holds_up: held.length, effort: total.effort };
      });
  const free = [...tasks.values()].filter((t) => t.as !== "blocked" && t.as !== "whole" && (waiting.has(t.id) || t.parent !== null));
  return { blockers: most(free.map((t) => t.id)), outside: most([...waiting.keys()].filter((id) => !tasks.has(id))) };
}

/** The most days in AGES_D that it is as old as. */
const ageOf = (ms: number): number => Math.max(AGES_D[0], ...AGES_D.filter((d) => ms >= d * DAY_MS));

type Summary = Pick<Outstanding, "open" | "effort" | "unassignable" | "by_queue" | "by_needs" | "by_importance" | "by_age"> & Blockers;

/** offers is what each worker about offers, with all it implies. */
export function summarize(unfinished: readonly Unfinished[], waits: readonly (readonly [string, string])[], offers: readonly (readonly string[])[], now: number): Summary {
  const draw = drawing();
  const effort = { open: new Total(), ready: new Total(), blocked: new Total(), later: new Total(), leased: new Total() };
  const open = { ready: 0, blocked: 0, later: 0 };
  const [queues, needs, importances, ages] = [new Groups<string>(), new Groups<string>(), new Groups<number>(), new Groups<number>()];
  let unassignable = 0;
  const offered = new Map<string, boolean>();
  for (const t of unfinished) {
    if (!t.asked || t.as === "whole") continue;
    const hours = draw(t);
    effort[t.as].add(hours);
    if (t.as === "leased") continue;
    effort.open.add(hours);
    open[t.as]++;
    queues.put(t.queue, t, hours);
    needs.put(t.needs, t, hours);
    importances.put(t.importance, t, hours);
    ages.put(ageOf(now - t.created_at), t, hours);
    if (t.as !== "ready") continue;
    let can = offered.get(t.needs);
    if (can === undefined) offered.set(t.needs, (can = offeredBy(offers, t.needs)));
    if (!can) unassignable++;
  }
  return {
    open,
    unassignable,
    effort: { open: effort.open.effort, ready: effort.ready.effort, blocked: effort.blocked.effort, later: effort.later.effort, leased: effort.leased.effort },
    by_queue: queues.list(([a], [b]) => by(a, b)).map(([queue, counts]) => ({ queue, ...counts })),
    by_needs: needs
      .list(([a, g], [b, h]) => h.open - g.open || by(a, b))
      .slice(0, SHOWN.needs)
      .map(([signature, counts]) => ({ needs: capabilitiesOf(signature), ...counts })),
    by_importance: importances.list(([a], [b]) => b - a).map(([importance, counts]) => ({ importance, ...counts })),
    by_age: ages.list(([a], [b]) => a - b).map(([from_d, counts]) => ({ from_d, ...counts })),
    ...blockersOf(new Map(unfinished.map((t) => [t.id, t])), waits),
  };
}
