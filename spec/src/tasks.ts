// The work model's closed sets (PLAN §2): what a task, an attempt, an edge, an alert and a policy
// can be. The OrgDO's SQL CHECK constraints repeat the stable ones (worker/src/org/schema.ts), and
// a test keeps the two equal. Event types are typed here but not CHECKed: they grow often, and a
// CHECK can only change by rebuilding the event log.

/** PLAN §2.2. `open` splits into derived views (ready, blocked, later, unassignable) that are computed, not stored. */
export const TASK_STATES = ["reported", "open", "leased", "done", "decomposed", "failed", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** A prerequisite in one of these states satisfies tasks waiting for it. Cancelled counts, as in Tasklines, so dependents still resolve. */
export const SATISFIED_STATES = ["done", "cancelled"] as const satisfies readonly TaskState[];
export const isSatisfied = (state: TaskState): boolean => SATISFIED_STATES.some((s) => s === state);

/** The derived views of an open task (PLAN §2.2), computed, not stored. Unassignable comes with capability matching. */
export const OPEN_VIEWS = ["ready", "blocked", "later"] as const;
export type OpenView = (typeof OPEN_VIEWS)[number];

/** Ages by which get_outstanding groups open tasks: at least this many days, and less than the next. */
export const AGES_D = [0, 1, 7, 30] as const;

/** How many days get_flow looks back over. */
export const FLOW_DAYS = { default: 28, max: 90 } as const;

/** How an attempt (one lease) ended. */
export const ATTEMPT_OUTCOMES = ["done", "decomposed", "failed", "released", "expired", "revoked"] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

/** Dependency kinds: `after` is finish-to-start (Tasklines' after:). start-after comes later. */
export const EDGE_KINDS = ["after"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** Where a task goes when its reporter names no queue. */
export const DEFAULT_QUEUE = "default";

/**
 * A task's needs, or a worker's offer, as one key (PLAN §5.1, §5.5): capability names are
 * case-insensitive, so lower case, without repeats, sorted, comma-joined. "" needs nothing.
 */
export const capabilitySignature = (names: readonly string[]): string => [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))].sort().join(",");
export const capabilitiesOf = (signature: string): string[] => (signature === "" ? [] : signature.split(","));

/** PLAN §2.3. */
export const VALUE_CURVE_KINDS = ["standard", "deadline", "decay", "expedite", "window"] as const;
export type ValueCurveKind = (typeof VALUE_CURVE_KINDS)[number];
/** A task's value curve unless its reporter gives one: constant value, gently aging. */
export const DEFAULT_VALUE_CURVE = { kind: "standard" } as const satisfies { kind: ValueCurveKind };

/** A single-point estimate gets this spread: p90 = p50 × ratio (PLAN §2.4). */
export const DEFAULT_P90_RATIO = 2;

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

/** A lease lasts as long as this many heartbeats, so one that goes missing does not end it. */
export const BEATS_PER_LEASE = 3;

/** Why a lease call is refused (PLAN §3.3: a stale fence gets lease_lost). */
export const LEASE_REFUSALS = ["no_lease", "stale_fence", "expired", "not_your_lease"] as const;
export type LeaseRefusal = (typeof LEASE_REFUSALS)[number];

/**
 * Work-in-progress limits an organization's wip policy can change (PLAN §5.7): a worker holds
 * per_worker leases at once unless its ask says max_tasks, which is capped at per_worker_max.
 */
export const WIP_POLICY_DEFAULTS = { per_worker: 1, per_worker_max: 4 } as const;
export type WipPolicy = { -readonly [K in keyof typeof WIP_POLICY_DEFAULTS]: number };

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
 * What a forecast says of how far to trust it (PLAN §4.2): that the organization is paused; that tasks are left out since
 * no worker about offers what they need, or since they wait for what cannot be foretold; and that some go by
 * estimates nothing checks, or by a guess.
 */
export const FORECAST_NOTES = ["paused", "no_worker", "waits", "estimates", "guesses"] as const;

/** What each time a forecast gives means: in half the runs it was done by then, in 85%, and in 95%. */
export const FORECAST_TIMES = { p50: "As likely before as after", p85: "Likely before", p95: "Very likely before" } as const;

/** What ask_for_work answers (PLAN §3.1): a closed set, so "nothing to do" is an answer, not an error. */
export const ASK_OUTCOMES = ["task", "try_again_later"] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];

/** Why ask_for_work says to try again later (PLAN §3.1). */
export const TRY_AGAIN_REASONS = ["no_ready_work", "no_matching_capability", "wip_limit_reached", "outside_availability", "organization_paused", "rate_limited"] as const;
export type TryAgainReason = (typeof TRY_AGAIN_REASONS)[number];

/** How long ask_for_work may hold a request (REST, PLAN §3.1), and when to ask again by default. */
export const ASK_LIMITS = { max_wait_s: 25, retry_after_s: 30 } as const;

/** Importance on the small closed scale (PLAN §2.3). */
export const IMPORTANCE = { min: 1, max: 5, default: 3 } as const;

/** What a worker can report about its lease (PLAN §3.3): attempt outcomes a worker chooses. */
export const REPORT_OUTCOMES = ["done", "decomposed", "failed"] as const satisfies readonly AttemptOutcome[];
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];

/** Why an attempt failed (PLAN §3.3). */
export const FAILURE_CLASSES = ["blocked_by_missing_info", "environment", "too_large", "wrong_capability", "bug", "other"] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** The rules by which the system adds a task about another (PLAN §5.8): to split it, find out what it lacks, try something out, check it once done, or find why it keeps failing. */
export const SYSTEM_RULES = ["decompose", "research", "experiment", "review", "root_cause"] as const;
export type SystemRule = (typeof SYSTEM_RULES)[number];

/** A task with one of these tags, with or without a # before it, is reviewed once it is done. */
export const REVIEWED_TAGS = ["prod", "security", "migration", "review" satisfies SystemRule] as const;

/**
 * An organization's rule policy: after how many failures of the kind each answers a rule adds its
 * task, the estimate past which a task is split first, and the most tasks rules add in a day. 0 is never.
 */
export const RULE_POLICY_DEFAULTS = { decompose_after: 1, research_after: 1, experiment_after: 2, root_cause_after: 5, review: 1, max_task_h: 0, change_retries: 1, a_day: 100 } as const;
export type RulePolicy = { -readonly [K in keyof typeof RULE_POLICY_DEFAULTS]: number };

/** Evidence is kept by reference (PLAN §3.3): a commit SHA, a URL (a PR, a build), or a 256t CID. */
export const EVIDENCE_KINDS = ["commit", "url", "cid"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const ALERT_STATES = ["open", "acked", "resolved", "muted"] as const;
export type AlertState = (typeof ALERT_STATES)[number];

/**
 * What the system watches an organization for (PLAN §5.9).
 * Flow: ready work that needs what no worker offers; ready work nobody takes, or that others are taken before; a
 * task held far longer than it was to take; open tasks growing much faster than they are done, and far fewer done than before.
 * Structure: a deadline likely to be missed; work that waited for what was then cancelled; a task split over and over.
 * Quality: a task that keeps failing or being reopened, and a worker or a queue whose work mostly fails.
 * Suspicious: text that tries to steer whoever is given it; a burst of reports; work done faster than it can be;
 * and what a credential did just before it was revoked.
 */
export const DETECTORS = [
  "unassignable", "failing", "untaken", "growth",
  "starved", "held", "slowdown",
  "late", "after_cancelled", "oversplit",
  "failing_worker", "failing_queue", "reopened",
  "steering", "burst", "too_fast", "before_revoked",
] as const;
export type Detector = (typeof DETECTORS)[number];

/** What an alert's subject is, by its detector; null for the organization as a whole. */
export const DETECTOR_SUBJECTS = {
  unassignable: "needs", failing: "task", untaken: "queue", growth: null,
  starved: "queue", held: "task", slowdown: null,
  late: "task", after_cancelled: "task", oversplit: "task",
  failing_worker: "worker", failing_queue: "queue", reopened: "task",
  steering: "task", burst: "worker", too_fast: "worker", before_revoked: "worker",
} as const satisfies Record<Detector, "task" | "queue" | "worker" | "needs" | null>;

/** An organization's detector policy: how far each goes before it is an alert. 0 turns a detector off, for the settings that allow it. */
export const DETECTOR_POLICY_DEFAULTS = {
  active_h: 24, recent_h: 168,
  unassignable_h: 1, failing_after: 3, untaken_h: 24, growth_ratio: 1.5, growth_min: 50, growth_h: 24,
  starved_h: 168, held_ratio: 4, slow_ratio: 0.5, slow_min: 20,
  late_chance: 0.15, after_cancelled: 1, split_levels: 4,
  bad_ratio: 0.5, bad_min: 10, reopened_after: 3,
  steering: 1, burst_an_hour: 200, too_fast_s: 5, before_revoked_h: 1,
} as const;
export type DetectorPolicy = { -readonly [K in keyof typeof DETECTOR_POLICY_DEFAULTS]: number };

export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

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

/** What the append-only event log records (PLAN §2.1): the source of every view, webhook and export. */
export const EVENT_TYPES = [
  "task.reported",
  "task.done",
  "task.decomposed",
  "task.failed",
  "task.reopened",
  "task.cancelled",
  "task.edited",
  "task.noted",
  "edge.added",
  "edge.removed",
  "external.satisfied",
  "lease.issued",
  "lease.extended",
  "lease.released",
  "lease.expired",
  "lease.revoked",
  "report.late",
  "policy.set",
  "alert.opened",
  "alert.acked",
  "alert.muted",
  "alert.resolved",
  "organization.paused",
  "organization.resumed",
  "queue.declared",
  "queue.removed",
  "capability.declared",
  "capability.removed",
  "budget.set",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Id prefixes: ids are a prefix and a ULID, so a pasted id says what it names. */
export const ID_PREFIXES = { organization: "org_", task: "tsk_", lease: "ls_", alert: "alr_", invitation: "ivt_", external: "ext_" } as const;
export type IdKind = keyof typeof ID_PREFIXES;
