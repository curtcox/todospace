// The work model's closed sets (PLAN §2): what a task, an attempt, an edge, an alert and a policy
// can be. The OrgDO's SQL CHECK constraints repeat the stable ones (worker/src/org/schema.ts), and
// a test keeps the two equal. Event types are typed here but not CHECKed: they grow often, and a
// CHECK can only change by rebuilding the event log.

/** PLAN §2.2. `open` splits into derived views (ready, blocked, later, unassignable) that are computed, not stored. */
export const TASK_STATES = ["reported", "open", "leased", "done", "decomposed", "failed", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** How an attempt (one lease) ended. */
export const ATTEMPT_OUTCOMES = ["done", "decomposed", "failed", "released", "expired", "revoked"] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

/** Dependency kinds: `after` is finish-to-start (Tasklines' after:). start-after comes later. */
export const EDGE_KINDS = ["after"] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/** PLAN §2.3. */
export const VALUE_CURVE_KINDS = ["standard", "deadline", "decay", "expedite", "window"] as const;
export type ValueCurveKind = (typeof VALUE_CURVE_KINDS)[number];

/** Importance on the small closed scale (PLAN §2.3). */
export const IMPORTANCE = { min: 1, max: 5, default: 3 } as const;

/** Why an attempt failed (PLAN §3.3). */
export const FAILURE_CLASSES = ["blocked_by_missing_info", "environment", "too_large", "wrong_capability", "bug", "other"] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** Evidence is kept by reference (PLAN §3.3): a commit SHA, a URL (a PR, a build), or a 256t CID. */
export const EVIDENCE_KINDS = ["commit", "url", "cid"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const ALERT_STATES = ["open", "acked", "resolved", "muted"] as const;
export type AlertState = (typeof ALERT_STATES)[number];

export const ALERT_SEVERITIES = ["info", "warning", "critical"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

/** Policies are data, versioned (PLAN §2.1). */
export const POLICY_KINDS = ["scoring", "rule", "detector", "wip", "lease"] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

/** What the append-only event log records (PLAN §2.1): the source of every view, webhook and export. */
export const EVENT_TYPES = [
  "task.reported",
  "task.done",
  "task.decomposed",
  "task.failed",
  "task.reopened",
  "task.cancelled",
  "edge.added",
  "lease.issued",
  "lease.extended",
  "lease.released",
  "lease.expired",
  "lease.revoked",
  "report.late",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Id prefixes: ids are a prefix and a ULID, so a pasted id says what it names. */
export const ID_PREFIXES = { organization: "org_", task: "tsk_", lease: "ls_", alert: "alr_" } as const;
export type IdKind = keyof typeof ID_PREFIXES;
