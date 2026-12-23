// What is wrong in an organization (PLAN §5.9), as a pure function over what is counted in it,
// checked against spec/vectors/detectors.json. An alert is what a detector finds about one subject,
// so each says as much as it can in one: every task that needs the same, or is in the same queue.
import { capabilitiesOf, type DetectorPolicy, type Finding } from "@todospace/spec";

/** Ready tasks alike in queue and needs, and how many. A type, not an interface, so OrgDb reads it as a row. */
export type Waiting = { queue: string; needs: string; n: number };

export interface Facts {
  /** Whether the organization is, so that nobody can take anything. */
  paused: boolean;
  /** What each worker about offers, and all it implies. */
  offers: readonly (readonly string[])[];
  /** The ready tasks nothing has happened to for unassignable_h, and for untaken_h. */
  waited: { unassignable: readonly Waiting[]; untaken: readonly Waiting[] };
  /** Unfinished tasks, and how many of their attempts failed or expired. */
  failed: readonly { id: string; title: string; n: number }[];
  /** How many tasks are to be done now, and were growth_h ago; null if that is not known. */
  open: { now: number; before: number | null };
}

const tasks = (n: number, what: string): string => `${String(n)} ${what}task${n === 1 ? "" : "s"}`;
const hours = (h: number): string => `${String(h)} hour${h === 1 ? "" : "s"}`;

/** How many are waiting under each name. */
function totals(waiting: readonly Waiting[], by: "queue" | "needs"): [string, number][] {
  const n = new Map<string, number>();
  for (const w of waiting) n.set(w[by], (n.get(w[by]) ?? 0) + w.n);
  return [...n].sort(([a], [b]) => (a < b ? -1 : 1));
}

export function detect({ paused, offers, waited, failed, open }: Facts, policy: DetectorPolicy): Finding[] {
  const found: Finding[] = [];
  const offered = (needs: string) => needs === "" || offers.some((o) => capabilitiesOf(needs).every((n) => o.includes(n)));
  if (policy.unassignable_h > 0) {
    for (const [needs, n] of totals(waited.unassignable.filter((w) => !offered(w.needs)), "needs")) {
      found.push({ detector: "unassignable", severity: "warning", subject: needs, explanation: `${tasks(n, "ready ")} waiting over ${hours(policy.unassignable_h)} for ${capabilitiesOf(needs).join(" and ")}, which no worker who asked in the last ${hours(policy.active_h)} offers` });
    }
  }
  if (policy.failing_after > 0) {
    for (const t of failed) if (t.n >= policy.failing_after) found.push({ detector: "failing", severity: "warning", subject: t.id, explanation: `“${t.title}” has failed or been dropped ${String(t.n)} times` });
  }
  if (policy.untaken_h > 0 && !paused) {
    for (const [queue, n] of totals(waited.untaken.filter((w) => offered(w.needs)), "queue")) {
      found.push({ detector: "untaken", severity: "info", subject: queue, explanation: `${tasks(n, "ready ")} in the queue ${queue} that nobody has taken for over ${hours(policy.untaken_h)}` });
    }
  }
  const { now, before } = open;
  if (policy.growth_ratio > 0 && before !== null && now - before >= policy.growth_min && now >= before * policy.growth_ratio) {
    found.push({ detector: "growth", severity: "warning", subject: null, explanation: `${tasks(now, "open ")}, up from ${String(before)} ${hours(policy.growth_h)} ago: work is being added much faster than it is done` });
  }
  return found;
}
