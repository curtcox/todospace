// What is wrong in an organization (PLAN §5.9), as pure functions over what is counted in it, checked
// against spec/vectors/detectors.json. Each detector is one record: the setting that turns it off, what
// it looks at and what it finds. One added to DETECTORS does not compile until all of that is said here,
// and what is read of the organization's tables (worker/src/org/facts.ts) follows from it. An alert is
// what a detector finds about one subject, so each says as much as it can in one: every task that needs
// the same, or is in the same queue.
import { DETECTORS, capabilitiesOf, cut, type AlertSeverity, type Detector, type DetectorPolicy, type Finding } from "@todospace/spec";
import { offeredBy } from "./capabilities.ts";

// These are types, not interfaces, so OrgDb reads them as rows.
/** Tasks alike in queue and needs, and how many. */
export type Waiting = { queue: string; needs: string; n: number };
type Named = { id: string; title: string };

export interface Facts {
  /** Whether the organization is, so that nobody can take anything. */
  paused: boolean;
  /** What each worker about offers, and all it implies. */
  offers: readonly (readonly string[])[];
  /** The ready tasks nothing has happened to for unassignable_h. */
  unassignable: readonly Waiting[];
  /** Those nothing has happened to for untaken_h. */
  untaken: readonly Waiting[];
  /** And for starved_h. */
  starved: readonly Waiting[];
  /** The tasks reported in the last starved_h that were worked on. */
  taken: readonly Waiting[];
  /** Unfinished tasks, and how many of their attempts failed or expired. */
  failed: readonly (Named & { n: number })[];
  /** How many tasks are to be done now, and were growth_h ago; null if that is not known. */
  open: { now: number; before: number | null };
  /** Tasks being worked on, for how long, and the hours they were rarely to take over. */
  held: readonly (Named & { worker: string; held_h: number; est_h: number })[];
  /** How many tasks were done in the last recent_h, and in as long before it. */
  done: { now: number; before: number };
  /** Unfinished tasks with a deadline: whether it is past, and if not the chance of missing it. */
  due: readonly (Named & { due: string; over: boolean; chance: number })[];
  /** Tasks not finished that were said to wait for one cancelled lately. */
  after_cancelled: readonly (Named & { cancelled: string })[];
  /** Things outside the organization that have not happened, as far as anyone said: the first unfinished task that waits for each, how many do, for how long, and whether it was cancelled where it is a task. */
  outside: readonly (Named & { n: number; source: string; there: string; waited_h: number; cancelled: boolean })[];
  /** Ready tasks with no start and nothing to wait for, the sentence said of each that reads as if it had (waits.ts), and the unfinished task that names, if one. */
  put_off: readonly (Named & { says: string; names: string | null })[];
  /** The tasks now in parts, and the one each is a part of. */
  split: readonly (Named & { parent: string | null })[];
  /** How attempts ended lately, by worker and queue: how many did their task or failed, how many of them failed, and how many did it within too_fast_s. */
  ended: readonly { worker: string; queue: string; n: number; bad: number; fast: number }[];
  /** Unfinished tasks, and how often each was reopened lately. */
  reopened: readonly (Named & { n: number })[];
  /** Ready tasks that are decisions, and the sentence said of each that reads as its answer (answers.ts). */
  answered: readonly (Named & { answer: string })[];
  /** Unfinished tasks whose text tries to steer its reader, and how (markers.ts). */
  steering: readonly (Named & { how: string })[];
  /** How many tasks each reported in the last hour. */
  reported: readonly { worker: string; n: number }[];
  /** Workers with a credential revoked lately, and how many tasks it reported or finished in the before_revoked_h before. */
  before_revoked: readonly { worker: string; n: number }[];
}

const tasks = (n: number, what = ""): string => `${String(n)} ${what}task${n === 1 ? "" : "s"}`;
const hours = (h: number): string => `${String(h)} hour${h === 1 ? "" : "s"}`;
const percent = (share: number): string => `${String(Math.round(share * 100))}%`;
const rounded = (h: number): number => (h < 10 ? Math.round(h * 10) / 10 : Math.round(h));

/** How much of what someone said an alert repeats. */
const QUOTED = 200;

/** Facts of an organization in which nothing is wrong. */
export const NOTHING: Facts = {
  paused: false, offers: [], unassignable: [], untaken: [], starved: [], taken: [], failed: [], open: { now: 0, before: null }, held: [], done: { now: 0, before: 0 },
  due: [], after_cancelled: [], outside: [], put_off: [], split: [], ended: [], reopened: [], answered: [], steering: [], reported: [], before_revoked: [],
};

/** Those alike by a name, added up, in its order. */
function totals<K extends string, N extends string>(rows: readonly (Record<K, string> & Record<N, number>)[], by: K, of: N): Map<string, number> {
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(r[by], (sums.get(r[by]) ?? 0) + r[of]);
  return new Map([...sums].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Each task that is split and is not a part of one that is, and how many levels of parts it has. */
function splitLevels(split: Facts["split"]): (Named & { levels: number })[] {
  const parents = new Map(split.map((t) => [t.id, t.parent]));
  const levels = new Map<string, number>();
  for (const { id } of split) {
    let top = id;
    let n = 1;
    for (let up = parents.get(top); up != null && parents.has(up); up = parents.get(up)) {
      top = up;
      n++;
    }
    levels.set(top, Math.max(levels.get(top) ?? 0, n));
  }
  return split.flatMap(({ id, title }) => (levels.has(id) ? [{ id, title, levels: levels.get(id) ?? 0 }] : []));
}

interface Found {
  subject: string | null;
  explanation: string;
  /** Where it is not the detector's own. */
  severity?: AlertSeverity;
}

/** What a detector does, given that it looks at so much. */
interface Watching<K extends keyof Facts> {
  /** The setting that turns it off, at 0. */
  unless: keyof DetectorPolicy;
  severity: AlertSeverity;
  looks_at: readonly K[];
  find: (facts: Pick<Facts, K>, policy: DetectorPolicy) => Found[];
}
/** What it looks at is what its find may read. */
const watching = <K extends keyof Facts>(w: Watching<K>): Watching<keyof Facts> => w;

const offered = (offers: Facts["offers"]) => ({ needs }: Waiting): boolean => offeredBy(offers, needs);
const lately = (policy: DetectorPolicy): string => `in the last ${hours(policy.recent_h)}`;

/** Workers, or queues, whose work mostly fails. */
const failingBy = (by: "worker" | "queue") =>
  watching({
    unless: "bad_ratio",
    severity: "warning",
    looks_at: ["ended"],
    find: ({ ended }, policy) => {
      const bad = totals(ended, by, "bad");
      return [...totals(ended, by, "n")]
        .filter(([who, n]) => n >= policy.bad_min && (bad.get(who) ?? 0) >= n * policy.bad_ratio)
        .map(([who, n]) => ({ subject: who, explanation: `${String(bad.get(who) ?? 0)} of ${tasks(n)} ${by === "queue" ? `taken in the queue ${who}` : `${who} took`} ${lately(policy)} failed or ran out of time` }));
    },
  });

const WATCHING: Record<Detector, Watching<keyof Facts>> = {
  unassignable: watching({
    unless: "unassignable_h",
    severity: "warning",
    looks_at: ["unassignable", "offers"],
    find: ({ unassignable, offers }, policy) =>
      [...totals(unassignable.filter((w) => !offered(offers)(w)), "needs", "n")].map(([needs, n]) => ({
        subject: needs,
        explanation: `${tasks(n, "ready ")} waiting over ${hours(policy.unassignable_h)} for ${capabilitiesOf(needs).join(" and ")}, which no worker who asked in the last ${hours(policy.active_h)} offers`,
      })),
  }),
  failing: watching({
    unless: "failing_after",
    severity: "warning",
    looks_at: ["failed"],
    find: ({ failed }, policy) => failed.filter((t) => t.n >= policy.failing_after).map((t) => ({ subject: t.id, explanation: `“${t.title}” has failed or been dropped ${String(t.n)} times` })),
  }),
  untaken: watching({
    unless: "untaken_h",
    severity: "info",
    looks_at: ["untaken", "offers", "paused"],
    find: ({ untaken, offers, paused }, policy) =>
      paused ? [] : [...totals(untaken.filter(offered(offers)), "queue", "n")].map(([queue, n]) => ({ subject: queue, explanation: `${tasks(n, "ready ")} in the queue ${queue} that nobody has taken for over ${hours(policy.untaken_h)}` })),
  }),
  growth: watching({
    unless: "growth_ratio",
    severity: "warning",
    looks_at: ["open"],
    find: ({ open: { now, before } }, policy) =>
      before === null || now - before < policy.growth_min || now < before * policy.growth_ratio
        ? []
        : [{ subject: null, explanation: `${tasks(now, "open ")}, up from ${String(before)} ${hours(policy.growth_h)} ago: work is being added much faster than it is done` }],
  }),
  starved: watching({
    unless: "starved_h",
    severity: "warning",
    looks_at: ["starved", "taken", "offers", "paused"],
    find: (facts, policy) => {
      if (facts.paused) return [];
      // Only what the same worker could have taken instead was taken before it.
      const alike = (w: Waiting) => facts.taken.find((t) => t.queue === w.queue && t.needs === w.needs)?.n ?? 0;
      const starved = facts.starved.map((w) => ({ ...w, before: alike(w) })).filter((w) => w.before > 0 && offered(facts.offers)(w));
      const before = totals(starved, "queue", "before");
      return [...totals(starved, "queue", "n")].map(([queue, n]) => ({
        subject: queue,
        explanation: `${tasks(n, "ready ")} in the queue ${queue} passed over for ${hours(policy.starved_h)}, while ${tasks(before.get(queue) ?? 0)} like them, reported since, ${before.get(queue) === 1 ? "was" : "were"} taken`,
      }));
    },
  }),
  held: watching({
    unless: "held_ratio",
    severity: "warning",
    looks_at: ["held"],
    find: ({ held }, policy) =>
      held
        .filter((t) => t.held_h >= t.est_h * policy.held_ratio)
        .map((t) => ({ subject: t.id, explanation: `${t.worker} has held “${t.title}” for ${hours(rounded(t.held_h))}, though it was to take ${hours(rounded(t.est_h))} at most` })),
  }),
  slowdown: watching({
    unless: "slow_ratio",
    severity: "warning",
    looks_at: ["open", "done", "paused"],
    find: ({ open, done, paused }, policy) =>
      paused || open.now === 0 || done.before < policy.slow_min || done.now >= done.before * policy.slow_ratio
        ? []
        : [{ subject: null, explanation: `${tasks(done.now)} done ${lately(policy)}, down from ${String(done.before)} in as long before, though there is work to do` }],
  }),
  late: watching({
    unless: "late_chance",
    severity: "warning",
    looks_at: ["due"],
    find: ({ due }, policy) =>
      due
        .filter((t) => t.over || t.chance > policy.late_chance)
        .map((t) => (t.over ? { subject: t.id, severity: "critical", explanation: `“${t.title}” was due ${t.due} and is not done` } : { subject: t.id, explanation: `“${t.title}” is due ${t.due}, and has a ${percent(t.chance)} chance of being late` })),
  }),
  after_cancelled: watching({
    unless: "after_cancelled",
    severity: "info",
    looks_at: ["after_cancelled"],
    find: ({ after_cancelled }) => {
      const gone = new Map<string, Named & { cancelled: string[] }>();
      for (const { cancelled, ...t } of after_cancelled) gone.set(t.id, { ...t, cancelled: [...(gone.get(t.id)?.cancelled ?? []), cancelled] });
      return [...gone.values()].map((t) => ({
        subject: t.id,
        explanation: `“${t.title}” waited for ${t.cancelled.map((c) => `“${c}”`).join(" and ")}, which ${t.cancelled.length === 1 ? "was" : "were"} cancelled: it no longer waits, and may lack what it needs`,
      }));
    },
  }),
  oversplit: watching({
    unless: "split_levels",
    severity: "warning",
    looks_at: ["split"],
    find: ({ split }, policy) =>
      splitLevels(split)
        .filter((t) => t.levels > policy.split_levels)
        .map((t) => ({ subject: t.id, explanation: `“${t.title}” is split into parts that are split again, ${String(t.levels)} levels deep` })),
  }),
  outside: watching({
    unless: "outside_h",
    severity: "warning",
    looks_at: ["outside"],
    find: ({ outside }, policy) => {
      const waits = new Map<string, string[]>();
      for (const { id, title, n, source, there, waited_h, cancelled } of outside) {
        if (!cancelled && waited_h < policy.outside_h) continue;
        const who = `“${title}”${n === 1 ? "" : ` and ${tasks(n - 1, "other ")}`} ${n === 1 ? "has" : "have"} waited ${hours(rounded(waited_h))} for ${there} in ${source}`;
        const what = cancelled ? "It was cancelled there: stop waiting for it, or wait for something else" : "If that has happened, say so";
        waits.set(id, [...(waits.get(id) ?? []), `${who}. ${what}`]);
      }
      return [...waits].map(([subject, says]) => ({ subject, explanation: says.join(". ") }));
    },
  }),
  put_off: watching({
    unless: "put_off",
    severity: "info",
    looks_at: ["put_off"],
    find: ({ put_off }) =>
      put_off.map((t) => ({
        subject: t.id,
        explanation: `“${t.title}” is ready, but what is said of it reads as if it were not: “${cut(t.says, QUOTED)}” ${t.names === null ? "Give it a start date, or something to wait for" : `Have it wait for ${t.names}, or give it a start date`}. If it can be done now, add a note “Nothing to wait for”`,
      })),
  }),
  failing_worker: failingBy("worker"),
  failing_queue: failingBy("queue"),
  reopened: watching({
    unless: "reopened_after",
    severity: "warning",
    looks_at: ["reopened"],
    find: ({ reopened }, policy) => reopened.filter((t) => t.n >= policy.reopened_after).map((t) => ({ subject: t.id, explanation: `“${t.title}” was reopened ${String(t.n)} times ${lately(policy)}` })),
  }),
  answered: watching({
    unless: "answered",
    severity: "info",
    looks_at: ["answered"],
    find: ({ answered }) =>
      answered.map((t) => ({ subject: t.id, explanation: `“${t.title}” is still to be answered, but what is said of it reads as the answer: “${cut(t.answer, QUOTED)}” If it is, answer it so. If not, add a note with “Left:” and what is still to decide` })),
  }),
  steering: watching({
    unless: "steering",
    severity: "critical",
    looks_at: ["steering"],
    find: ({ steering }) => steering.map((t) => ({ subject: t.id, explanation: `The text of “${t.title}” ${t.how}. Read it before a worker does, and find out who wrote it` })),
  }),
  burst: watching({
    unless: "burst_an_hour",
    severity: "warning",
    looks_at: ["reported"],
    find: ({ reported }, policy) => reported.filter(({ n }) => n >= policy.burst_an_hour).map(({ worker, n }) => ({ subject: worker, explanation: `${worker} reported ${tasks(n)} within an hour` })),
  }),
  too_fast: watching({
    unless: "too_fast_s",
    severity: "warning",
    looks_at: ["ended"],
    find: ({ ended }, policy) =>
      [...totals(ended, "worker", "fast")]
        .filter(([, n]) => n >= policy.bad_min)
        .map(([worker, n]) => ({ subject: worker, explanation: `${worker} said ${tasks(n)} ${lately(policy)} to be done within ${String(policy.too_fast_s)} seconds of being given ${n === 1 ? "it" : "them"}` })),
  }),
  before_revoked: watching({
    unless: "before_revoked_h",
    severity: "critical",
    looks_at: ["before_revoked"],
    find: ({ before_revoked }, policy) =>
      [...totals(before_revoked, "worker", "n")]
        .filter(([, n]) => n > 0)
        .map(([worker, n]) => ({ subject: worker, explanation: `A credential of ${worker} was revoked, and ${tasks(n)} ${n === 1 ? "was" : "were"} reported or finished with it in the ${hours(policy.before_revoked_h)} before: see that it was they who did` })),
  }),
};

const watchingNow = (policy: DetectorPolicy): Detector[] => DETECTORS.filter((d) => policy[WATCHING[d].unless] > 0);

/** What the detectors that are on look at: nothing else need be known. */
export const lookedAt = (policy: DetectorPolicy): ReadonlySet<keyof Facts> => new Set(watchingNow(policy).flatMap((d) => WATCHING[d].looks_at));

export const detect = (facts: Facts, policy: DetectorPolicy): Finding[] =>
  watchingNow(policy).flatMap((detector) => {
    const { severity, find } = WATCHING[detector];
    return find(facts, policy).map((found) => ({ detector, severity, ...found }));
  });
