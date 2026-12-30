// The work model's closed sets (PLAN §2): what a task, an attempt, an edge and an alert
// can be; policies are in policies.ts. The OrgDO's SQL CHECK constraints repeat the stable ones (worker/src/org/schema.ts), and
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

/** A lease lasts as long as this many heartbeats, so one that goes missing does not end it. */
export const BEATS_PER_LEASE = 3;

/** Why a lease call is refused (PLAN §3.3: a stale fence gets lease_lost). */
export const LEASE_REFUSALS = ["no_lease", "stale_fence", "expired", "not_your_lease"] as const;
export type LeaseRefusal = (typeof LEASE_REFUSALS)[number];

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

/** Evidence is kept by reference (PLAN §3.3): a commit SHA, a URL (a PR, a build), or a 256t CID. */
export const EVIDENCE_KINDS = ["commit", "url", "cid"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const ALERT_STATES = ["open", "acked", "resolved", "muted"] as const;
export type AlertState = (typeof ALERT_STATES)[number];

/**
 * What the system watches an organization for (PLAN §5.9).
 * Flow: ready work that needs what no worker offers; ready work nobody takes, or that others are taken before; a
 * task held far longer than it was to take; open tasks growing much faster than they are done, and far fewer done than before.
 * Structure: a deadline likely to be missed; work that waited for what was then cancelled; a task split over and over;
 * and something outside the organization waited for so long that it may have happened, with nobody saying so.
 * Work that can only be handed back: a ready task whose text or notes put it off, or say that it waits.
 * Quality: a decision still open though a note reads as its answer; a task that keeps failing or being reopened, and a worker or a queue whose work mostly fails.
 * Suspicious: text that tries to steer whoever is given it; a burst of reports; work done faster than it can be;
 * and what a credential did just before it was revoked.
 */
export const DETECTORS = [
  "unassignable", "failing", "untaken", "growth",
  "starved", "held", "slowdown",
  "late", "after_cancelled", "oversplit", "outside", "put_off",
  "failing_worker", "failing_queue", "reopened", "answered",
  "steering", "burst", "too_fast", "before_revoked",
] as const;
export type Detector = (typeof DETECTORS)[number];

/** What an alert's subject is, by its detector; null for the organization as a whole. */
export const DETECTOR_SUBJECTS = {
  unassignable: "needs", failing: "task", untaken: "queue", growth: null,
  starved: "queue", held: "task", slowdown: null,
  late: "task", after_cancelled: "task", oversplit: "task", outside: "task", put_off: "task",
  failing_worker: "worker", failing_queue: "queue", reopened: "task", answered: "task",
  steering: "task", burst: "worker", too_fast: "worker", before_revoked: "worker",
} as const satisfies Record<Detector, "task" | "queue" | "worker" | "needs" | null>;

export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

/** What the append-only event log records (PLAN §2.1): the source of every view, webhook and export. */
export const EVENT_TYPES = [
  "task.reported",
  "task.accepted",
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
  "alert_topic.set",
  "alert_topic.removed",
  "wake_topic.set",
  "wake_topic.removed",
  "content_store.set",
  "content_store.removed",
  "content.published",
  "organization.paused",
  "organization.resumed",
  "queue.declared",
  "queue.removed",
  "capability.declared",
  "capability.removed",
  "budget.set",
  "reporter.blocked",
  "reporter.unblocked",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Id prefixes: ids are a prefix and a ULID, so a pasted id says what it names. */
export const ID_PREFIXES = { organization: "org_", task: "tsk_", lease: "ls_", alert: "alr_", invitation: "ivt_", external: "ext_" } as const;
export type IdKind = keyof typeof ID_PREFIXES;
