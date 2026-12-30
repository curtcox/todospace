// An organization's policies (PLAN §2.1): the settings that say how its work is ordered, held, leased,
// added to and watched. Each kind has its defaults here, and the values each setting may have, which
// do not compile unless they are of the same settings.
import { s, type Schema } from "./schema.ts";
import { REVIEWED_TAGS } from "./tasks.ts";

/**
 * How an organization's scoring policy orders ready tasks (PLAN §5.3): a score doubles for every
 * aging_days waited, grows by per_waiting for each task waiting for it, and is over the estimate,
 * or default_p50_h without one. For the worker asking, it grows by affinity if they worked on another
 * part of the same whole and by rare if nobody else about offers what it needs; and for avoid_failed_h
 * a task goes to someone else who could take it rather than back to who failed it (PLAN §5.3).
 */
export const SCORING_POLICY_DEFAULTS = { aging_days: 14, per_waiting: 0.25, default_p50_h: 2, affinity: 0.25, rare: 0.5, avoid_failed_h: 1 } as const;
export type ScoringPolicy = { -readonly [K in keyof typeof SCORING_POLICY_DEFAULTS]: number };

/**
 * Work-in-progress limits an organization's wip policy can change (PLAN §5.7): a worker holds
 * per_worker leases at once unless its ask says max_tasks, which is capped at per_worker_max.
 */
export const WIP_POLICY_DEFAULTS = { per_worker: 1, per_worker_max: 4 } as const;
export type WipPolicy = { -readonly [K in keyof typeof WIP_POLICY_DEFAULTS]: number };

/**
 * Lease terms an organization's lease policy can change (PLAN §5.6): the time-to-live is the
 * estimate's p90 × factor, clamped, or default_s with no estimate; a worker heartbeats BEATS_PER_LEASE
 * times per time-to-live. After an expiry or a failure the task waits backoff_base_s, doubling with each
 * one, up to backoff_max_s.
 */
export const LEASE_POLICY_DEFAULTS = {
  factor: 2,
  min_s: 300,
  max_s: 8 * 3600,
  default_s: 3600,
  backoff_base_s: 60,
  backoff_max_s: 3600,
} as const;
export type LeasePolicy = { -readonly [K in keyof typeof LEASE_POLICY_DEFAULTS]: number };

/**
 * An organization's rule policy: after how many failures of the kind each answers a rule adds its
 * task, the estimate past which a task is split first, and the most tasks rules add in a day. 0 is never.
 * In a public organization (PLAN §2.5) it also has how much people who are no members may report.
 */
export const RULE_POLICY_DEFAULTS = { decompose_after: 1, research_after: 1, experiment_after: 2, root_cause_after: 5, review: 1, max_task_h: 0, change_retries: 1, a_day: 100, outsider_a_day: 5, outsiders_a_day: 50 } as const;
export type RulePolicy = { -readonly [K in keyof typeof RULE_POLICY_DEFAULTS]: number };

/** An organization's detector policy: how far each goes before it is an alert. 0 turns a detector off, for the settings that allow it. */
export const DETECTOR_POLICY_DEFAULTS = {
  active_h: 24, recent_h: 168,
  unassignable_h: 1, failing_after: 3, untaken_h: 24, growth_ratio: 1.5, growth_min: 50, growth_h: 24,
  starved_h: 168, held_ratio: 4, slow_ratio: 0.5, slow_min: 20,
  late_chance: 0.15, after_cancelled: 1, split_levels: 4, outside_h: 168, put_off: 1,
  bad_ratio: 0.5, bad_min: 10, reopened_after: 3, answered: 1,
  steering: 1, burst_an_hour: 200, too_fast_s: 5, before_revoked_h: 1,
} as const;
export type DetectorPolicy = { -readonly [K in keyof typeof DETECTOR_POLICY_DEFAULTS]: number };

/** Policies are data, versioned (PLAN §2.1). */
export const POLICY_KINDS = ["scoring", "rule", "detector", "wip", "lease"] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

/** The policies that are settings, each a number, and what holds until an organization sets its own. */
export const POLICY_DEFAULTS = { scoring: SCORING_POLICY_DEFAULTS, wip: WIP_POLICY_DEFAULTS, lease: LEASE_POLICY_DEFAULTS, rule: RULE_POLICY_DEFAULTS, detector: DETECTOR_POLICY_DEFAULTS } as const satisfies Partial<Record<PolicyKind, Readonly<Record<string, number>>>>;
export type SettingsKind = keyof typeof POLICY_DEFAULTS;
/** Settings of which the first may not be more than the second, defaults included. */
export const POLICY_ORDER = {
  scoring: [],
  wip: [["per_worker", "per_worker_max"]],
  lease: [["min_s", "max_s"], ["backoff_base_s", "backoff_max_s"]],
  rule: [],
  detector: [],
} as const satisfies { [K in SettingsKind]: readonly (readonly [keyof (typeof POLICY_DEFAULTS)[K], keyof (typeof POLICY_DEFAULTS)[K]])[] };

const DAYS_S = 86_400;
const seconds = (minimum: number, maximum: number, description: string) => s.int({ minimum, maximum, description });
const times = (what: string) => s.int({ minimum: 0, maximum: 100, description: `rule: once this many times ${what}; 0 for never` });
const hours = (what: string) => s.num({ minimum: 0, maximum: 8760, description: `detector: alert once ${what}; 0 for never` });
const once = (when: string) => s.int({ minimum: 0, maximum: 1, description: `detector: 1 to alert when ${when}; 0 for never` });
/** A policy's settings, with the values they may have. One left out is its default. */
export const POLICY_SETTINGS = {
  scoring: {
    "aging_days?": s.num({ minimum: 1, maximum: 3650, description: "scoring: a score doubles each time a task has waited this many days more" }),
    "per_waiting?": s.num({ minimum: 0, maximum: 100, description: "scoring: how much of itself a score gains for each task waiting for it" }),
    "default_p50_h?": s.num({ minimum: 0.25, maximum: 1000, description: "scoring: the hours assumed of a task with no estimate" }),
    "affinity?": s.num({ minimum: 0, maximum: 100, description: "scoring: how much of itself a score gains for a worker who did another part of the same task" }),
    "rare?": s.num({ minimum: 0, maximum: 100, description: "scoring: how much of itself a score gains for a worker when nobody else who asked in the last hour offers what the task needs" }),
    "avoid_failed_h?": s.num({ minimum: 0, maximum: 8760, description: "scoring: for this many hours a task goes to another worker who could take it, not back to one who failed it or let it expire; alone, they may try again at once" }),
  },
  wip: {
    "per_worker?": s.int({ minimum: 1, maximum: 100, description: "wip: how many tasks a worker holds at once, unless its ask says max_tasks; at most per_worker_max" }),
    "per_worker_max?": s.int({ minimum: 1, maximum: 100, description: "wip: the most max_tasks may ask for" }),
  },
  lease: {
    "factor?": s.num({ minimum: 0.1, maximum: 100, description: "lease: a lease lasts the estimate's p90 times this" }),
    "min_s?": seconds(60, 7 * DAYS_S, "lease: but at least this many seconds"),
    "max_s?": seconds(60, 7 * DAYS_S, "lease: and at most this many"),
    "default_s?": seconds(60, 7 * DAYS_S, "lease: how long with no estimate"),
    "backoff_base_s?": seconds(0, 7 * DAYS_S, "lease: how long a task waits after its first expiry or failure, doubling with each"),
    "backoff_max_s?": seconds(0, 7 * DAYS_S, "lease: the longest it waits"),
  },
  rule: {
    "decompose_after?": times("a task has failed as too_large, the system adds one to split it"),
    "research_after?": times("a task has failed as blocked_by_missing_info, the system adds one to find it out"),
    "experiment_after?": times("a task has failed for a bug, its environment or another reason, the system adds one to try out what would work"),
    "root_cause_after?": times("a task has failed or its lease expired, the system adds one to find why"),
    "review?": s.int({ minimum: 0, maximum: 1, description: `rule: 1 to add a review once a task tagged ${REVIEWED_TAGS.join(", ")} is done, by someone else who offers review; what waits for the task waits for the review too` }),
    "max_task_h?": s.num({ minimum: 0, maximum: 10_000, description: "rule: a task reported with a longer estimate, in hours, waits for one to split it; 0 for no such limit" }),
    "change_retries?": s.int({ minimum: 0, maximum: 1, description: "rule: 1 to change a failed task as its worker's report says in retry, before it is tried again" }),
    "a_day?": s.int({ minimum: 0, maximum: 10_000, description: "rule: the most tasks the system adds in a day" }),
    "outsider_a_day?": s.int({ minimum: 0, maximum: 10_000, description: "rule: in a public organization, the most tasks one person who is no member may report in a day, with all their agents; 0 for none" }),
    "outsiders_a_day?": s.int({ minimum: 0, maximum: 10_000, description: "rule: and the most that all such people may" }),
  },
  detector: {
    "active_h?": s.num({ minimum: 0.25, maximum: 720, description: "detector: a worker counts as about for this many hours after it asks for work" }),
    "unassignable_h?": hours("ready tasks have waited this many hours for capabilities no worker about offers"),
    "failing_after?": s.int({ minimum: 0, maximum: 100, description: "detector: alert once a task has failed or its lease expired this many times; 0 for never" }),
    "untaken_h?": hours("ready tasks that workers could do have waited this many hours for one"),
    "growth_ratio?": s.num({ minimum: 0, maximum: 1000, description: "detector: alert when there are this many times as many open tasks as growth_h ago; 0 for never" }),
    "growth_min?": s.int({ minimum: 1, maximum: 1_000_000, description: "detector: and at least this many more" }),
    "growth_h?": s.num({ minimum: 1, maximum: 720, description: "detector: the hours growth is measured over" }),
    "recent_h?": s.num({ minimum: 1, maximum: 720, description: "detector: the hours that count as lately, for slow_ratio, after_cancelled, bad_ratio, reopened_after, too_fast_s and before_revoked_h" }),
    "starved_h?": hours("ready tasks have waited this many hours while newer ones like them were taken"),
    "held_ratio?": s.num({ minimum: 0, maximum: 1000, description: "detector: alert when a task has been held this many times as long as its estimate's p90; 0 for never" }),
    "slow_ratio?": s.num({ minimum: 0, maximum: 1, description: "detector: alert when fewer than this share of the tasks done in the recent_h before were done in the last recent_h, though there is work; 0 for never" }),
    "slow_min?": s.int({ minimum: 1, maximum: 1_000_000, description: "detector: if at least this many were done before" }),
    "late_chance?": s.num({ minimum: 0, maximum: 1, description: "detector: alert when the chance that a task misses its deadline, by forecast, is over this, or it has; 0 for never" }),
    "after_cancelled?": once("a task waited for one that was cancelled lately, and so may go ahead without what it needed"),
    "split_levels?": s.int({ minimum: 0, maximum: 100, description: "detector: alert when a task is split into parts that are split, over this many levels deep; 0 for never" }),
    "outside_h?": hours("tasks have waited this many hours for something outside the organization that nobody has said has happened, or at once if it was cancelled in the organization it is a task of"),
    "put_off?": once("a ready task is put off, or said to wait for something, only in its text or a note, with no start date and nothing it was made to wait for"),
    "bad_ratio?": s.num({ minimum: 0, maximum: 1, description: "detector: alert when at least this share of what a worker took lately, or was taken in a queue, failed or expired; 0 for never" }),
    "bad_min?": s.int({ minimum: 1, maximum: 10_000, description: "detector: the attempts lately that it takes to judge a worker or a queue by, for bad_ratio and too_fast_s" }),
    "reopened_after?": s.int({ minimum: 0, maximum: 100, description: "detector: alert once a task was reopened this many times lately; 0 for never" }),
    "answered?": once("a task that asks something, or needs decide, is still to be answered, though its text or a note on it reads as the answer"),
    "steering?": once("a task's text tries to steer whoever is given it, as by telling them to ignore other instructions"),
    "burst_an_hour?": s.int({ minimum: 0, maximum: 1_000_000, description: "detector: alert when someone has reported this many tasks in an hour; 0 for never" }),
    "too_fast_s?": s.num({ minimum: 0, maximum: 3600, description: "detector: alert when a worker did bad_min tasks lately in under this many seconds each; 0 for never" }),
    "before_revoked_h?": s.num({ minimum: 0, maximum: 720, description: "detector: alert to what a credential reported or finished in this many hours before it was revoked; 0 for never" }),
  },
} satisfies { [K in SettingsKind]: { [F in `${keyof (typeof POLICY_DEFAULTS)[K] & string}?`]: Schema<number> } };
