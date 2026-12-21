// What each operation answers, declared once next to the operation list: the Worker's handlers are
// typed to return these, and the client's call() returns them, so the two cannot drift apart.
// Every reply is JSON (JsonValue), which is what the REST surface sends.
import type { OperationName } from "./operations.ts";
import type { JsonValue } from "./schema.ts";
import type { PrincipalKind, Scope } from "./actions.ts";
import type { OpenView, ReportOutcome, TaskState, TryAgainReason } from "./tasks.ts";

/** whoami: the caller. */
export type Me = { id: string; kind: PrincipalKind; display_name: string; scopes: Scope[]; credential_id: string };

/** What a worker is told about a lease it holds (PLAN §3.1). */
export type LeaseGrant = { id: string; fence: number; expires_at: string; heartbeat_every_s: number };

/** A task as every operation shows it. view is set for open tasks (PLAN §2.2). */
export type TaskView = {
  id: string;
  queue: string;
  title: string;
  body: string;
  state: TaskState;
  view: OpenView | null;
  needs: string[];
  importance: number;
  tags: string[];
  est: { p50_h: number; p90_h: number | null } | null;
  not_before: string | null;
  parent: string | null;
  related_to: string | null;
  attempts: number;
  reported_by: string;
  created_at: string;
};

export type AskReply =
  | { outcome: "task"; lease: LeaseGrant; task: TaskView & { why: string }; resumed: boolean }
  | { outcome: "try_again_later"; retry_after_s: number; reason: TryAgainReason };

export type ReportDoneReply =
  | { outcome: Extract<ReportOutcome, "done">; task: string }
  | { outcome: Extract<ReportOutcome, "decomposed">; task: string; parts: string[]; lease: LeaseGrant | null }
  | { outcome: Extract<ReportOutcome, "failed">; task: string; not_before: string | null };

/** A live lease, as a manager sees it. */
export type LeaseView = { id: string; task: string; title: string; worker: string; issued_at: string; heartbeat_at: string; expires_at: string };

/** get_outstanding, first cut (PLAN §4.1; ^outstanding adds effort, trends and blockers). */
export type Outstanding = {
  by_state: { state: TaskState; count: number }[];
  open: Record<OpenView, number>;
  by_queue: { queue: string; open: number; ready: number }[];
  leases: LeaseView[];
};

/**
 * Each operation's reply. A missing operation, or a reply that is not JSON, does not compile:
 * Exactly makes the object's keys and the operation names agree.
 */
type Exactly<T extends Record<OperationName, JsonValue>> = T & Record<Exclude<keyof T, OperationName>, never>;
export type Replies = Exactly<{
  whoami: Me;
  ask_for_work: AskReply;
  heartbeat: LeaseGrant;
  release: { released: true };
  report_done: ReportDoneReply;
  report_needed: { created: { id: string; key: string | null }[] };
  list_my_leases: { leases: { lease: LeaseGrant; task: TaskView }[] };
  list_tasks: { tasks: (TaskView & { unmet: number })[]; next: string | null };
  get_outstanding: Outstanding;
}>;

export type ReplyOf<N extends OperationName> = Replies[N];
