// Leases inside the organization (PLAN §5.6): one live lease per task, each with a fresh fence;
// every call on a lease checks its fence; heartbeats extend it; expired ones return their task to
// open after a backoff. Each lease is an attempt, kept after the lease ends. The rules themselves
// are worker/src/analysis/leases.ts.
import { capabilitiesOf, defined, type AttemptOutcome, type LeaseGrant, type LeaseRefusal, type Result } from "@todospace/spec";
import { expired, leaseTerms, refuseLease, retryDelay_s, type LeaseTerms } from "../analysis/leases.ts";
import { ApiError } from "../errors.ts";
import { queueRefused, type OrgCall, type OrgDb } from "./db.ts";
import { allowsTask, type WorkLimits } from "../analysis/capabilities.ts";
import { allowsQueue } from "../analysis/queues.ts";
import { newId } from "../ids.ts";
import { iso } from "../time.ts";
import { leasePolicy } from "./policies.ts";
import { BAD_ENDS, outcomeIn, stateIs } from "./sets.ts";
import { changeState } from "./state.ts";
import { indexNotes } from "./texts.ts";
import { allGranted } from "./vocabulary.ts";
import { countAttempt } from "./workers.ts";

/** A row of leases, with its task's queue and needs. A type, not an interface, so OrgDb reads it as a row. */
export type Lease = {
  id: string;
  task_id: string;
  queue: string;
  needs: string;
  worker: string;
  fence: number;
  issued_at: number;
  heartbeat_at: number;
  expires_at: number;
};

const LEASE_COLUMNS = "id, task_id, worker, fence, issued_at, heartbeat_at, expires_at";
const SELECT_LEASES = `SELECT ${LEASE_COLUMNS}, (SELECT queue FROM tasks WHERE tasks.id = leases.task_id) AS queue, (SELECT needs FROM tasks WHERE tasks.id = leases.task_id) AS needs FROM leases`;
const MESSAGES: Record<LeaseRefusal, string> = {
  no_lease: "this lease has ended",
  stale_fence: "a newer lease on this task exists",
  expired: "this lease has expired",
  not_your_lease: "this lease belongs to another worker",
};

export const findLease = (db: OrgDb, id: string): Lease | null => db.one<Lease>(`${SELECT_LEASES} WHERE id = ?`, id) ?? null;

/** The live lease a call names, or why not: lease_lost (PLAN §3.3), forbidden for another worker's, or forbidden_queue. */
export function checkLease(db: OrgDb, call: OrgCall, id: string, fence: number): { ok: true; lease: Lease } | { ok: false; refused: ApiError } {
  const lease = findLease(db, id);
  const refusal = refuseLease(lease, { fence, actor: call.actor }, call.now);
  if (refusal === null && lease !== null) return allowsQueue(call.queues, lease.queue) ? { ok: true, lease } : { ok: false, refused: queueRefused(call, lease.queue) };
  const reason = refusal ?? "no_lease";
  return { ok: false, refused: new ApiError(reason === "not_your_lease" ? "forbidden" : "lease_lost", MESSAGES[reason], { reason, lease: id }) };
}

function requireLease(db: OrgDb, call: OrgCall, id: string, fence: number): Lease {
  const r = checkLease(db, call, id, fence);
  if (!r.ok) throw r.refused;
  return r.lease;
}

/**
 * Keep a report that came too late on the attempt it was for (PLAN §3.3), if the caller ran that
 * attempt. Returns whether it was kept.
 */
export function keepLateReport(db: OrgDb, call: OrgCall, leaseId: string, report: unknown): boolean {
  const attempt = db.one<{ task_id: string; worker: string }>("SELECT task_id, worker FROM attempts WHERE lease_id = ?", leaseId);
  if (attempt?.worker !== call.actor) return false;
  db.run("UPDATE attempts SET late_report_json = ? WHERE lease_id = ?", JSON.stringify({ at: call.now, report }), leaseId);
  db.event(call, "report.late", attempt.task_id, { lease: leaseId });
  return true;
}

/** The leases a worker holds: not one past its time that the object's alarm has yet to expire. */
export const heldBy = (db: OrgDb, worker: string, now: number): Lease[] =>
  db.all<Lease>(`${SELECT_LEASES} WHERE worker = ? AND expires_at > ?`, worker, now);

/** What a worker is told about a lease it holds. */
export const grantFor = (db: OrgDb, lease: Lease): LeaseGrant => grantOf(lease, terms(db, lease.task_id));

function terms(db: OrgDb, taskId: string): LeaseTerms {
  const est = db.one<{ p50: number | null; p90: number | null }>("SELECT est_p50_h AS p50, est_p90_h AS p90 FROM tasks WHERE id = ?", taskId);
  return leaseTerms(est ?? {}, leasePolicy(db));
}

const grantOf = (lease: Pick<Lease, "id" | "fence" | "expires_at">, t: LeaseTerms): LeaseGrant => ({
  id: lease.id,
  fence: lease.fence,
  expires_at: iso(lease.expires_at),
  heartbeat_every_s: t.heartbeat_every_s,
});

/** Lease an open task to the calling worker: a fresh fence, and a new attempt; or one at work that was done elsewhere. */
export function issueLease(db: OrgDb, call: OrgCall, taskId: string, elsewhere = false): LeaseGrant {
  const task = db.one<{ fence: number; attempts: number }>(`SELECT fence, attempts FROM tasks WHERE id = ? AND ${stateIs("open")}`, taskId);
  if (task === undefined) throw new ApiError("conflict", `${taskId} is not open`, { reason: "not_open" });
  const t = terms(db, taskId);
  const lease = { id: newId("lease", call.now), fence: task.fence + 1, expires_at: call.now + t.ttl_s * 1000 };
  changeState(db, call, taskId, "leased", { set: { fence: lease.fence, attempts: task.attempts + 1 } });
  db.run(`INSERT INTO leases (${LEASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`, lease.id, taskId, call.actor, lease.fence, call.now, call.now, lease.expires_at);
  db.run(
    "INSERT INTO attempts (lease_id, task_id, worker, number, fence, started_at, elsewhere) VALUES (?, ?, ?, ?, ?, ?, ?)",
    lease.id,
    taskId,
    call.actor,
    task.attempts + 1,
    lease.fence,
    call.now,
    elsewhere ? 1 : 0,
  );
  db.event(call, "lease.issued", taskId, { lease: lease.id, fence: lease.fence, expires_at: lease.expires_at });
  return grantOf(lease, t);
}

/** Extend a lease by its time-to-live from now (PLAN §3.2). */
export function heartbeat(db: OrgDb, call: OrgCall, id: string, fence: number, progress?: { progress?: number; note?: string }): LeaseGrant {
  const lease = requireLease(db, call, id, fence);
  const t = terms(db, lease.task_id);
  const expires_at = call.now + t.ttl_s * 1000;
  db.run("UPDATE leases SET heartbeat_at = ?, expires_at = ? WHERE id = ?", call.now, expires_at, id);
  db.event(call, "lease.extended", lease.task_id, { lease: id, expires_at, ...progress });
  return grantOf({ ...lease, expires_at }, t);
}

export interface AttemptReport {
  effort_h?: number;
  result?: Result;
  notes?: string;
  evidence?: unknown;
  failure?: unknown;
}

/** End a lease: it is no longer live, and its attempt records how it ended. The caller moves the task on. */
export function endLease(db: OrgDb, call: OrgCall, lease: Lease, outcome: AttemptOutcome, report: AttemptReport = {}): void {
  db.run("DELETE FROM leases WHERE id = ?", lease.id);
  db.run(
    "UPDATE attempts SET ended_at = ?, outcome = ?, effort_h = ?, result_json = ?, notes = ?, evidence_json = ?, failure_json = ? WHERE lease_id = ?",
    call.now,
    outcome,
    report.effort_h ?? null,
    report.result === undefined ? null : JSON.stringify(report.result),
    report.notes ?? null,
    report.evidence === undefined ? null : JSON.stringify(report.evidence),
    report.failure === undefined ? null : JSON.stringify(report.failure),
    lease.id,
  );
  countAttempt(db, lease.worker, lease.task_id, outcome);
  const said = [report.result?.choice, report.result?.text, report.notes].filter((t) => t !== undefined);
  if (said.length > 0) indexNotes(db, lease.task_id, said.join("\n"));
}

/** Back to open; after an expiry or a failure, not before the backoff for that many (PLAN §5.6). Returns that time. */
export function reopen(db: OrgDb, call: OrgCall, taskId: string, opts: { backoff: boolean }): number | null {
  let notBefore: number | null = null;
  if (opts.backoff) {
    const n = db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM attempts WHERE task_id = ? AND ${outcomeIn(BAD_ENDS)}`, taskId)?.n ?? 1;
    notBefore = call.now + retryDelay_s(n, leasePolicy(db)) * 1000;
  }
  changeState(db, call, taskId, "open", { set: { not_before: notBefore } });
  return notBefore;
}

/** Give a task back without failing it (PLAN §3.2). */
export function releaseLease(db: OrgDb, call: OrgCall, id: string, fence: number, reason?: string): { released: true } {
  const lease = requireLease(db, call, id, fence);
  endLease(db, call, lease, "released", { notes: reason });
  reopen(db, call, lease.task_id, { backoff: false });
  db.event(call, "lease.released", lease.task_id, { lease: id, ...defined({ reason }) });
  return { released: true };
}

/** One worker, by its principal's id; or a member with every agent on its account, whose ids are the member's, a slash and their own. */
export type Workers = { principal: string } | { member: string };

/** The member a principal is, or works for. */
export const memberOf = (principal: string): string => principal.split("/", 1)[0] ?? principal;
const isUnder = (member: string, worker: string): boolean => worker === member || worker.startsWith(`${member}/`);
export const isAmong = (whose: Workers, worker: string): boolean => ("member" in whose ? isUnder(whose.member, worker) : worker === whose.principal);

/** The leases those workers hold. "0" is the character after "/", so the range is every id under the member. */
const heldAmong = (db: OrgDb, whose: Workers, now: number): Lease[] =>
  "member" in whose
    ? [...heldBy(db, whose.member, now), ...db.all<Lease>(`${SELECT_LEASES} WHERE worker > ? AND worker < ? AND expires_at > ?`, `${whose.member}/`, `${whose.member}0`, now)]
    : heldBy(db, whose.principal, now);

/** End a lease its worker did not: what becomes of the task is the caller's to say. */
export function takeBack(db: OrgDb, call: OrgCall, lease: Lease): void {
  endLease(db, call, lease, "revoked");
  db.event(call, "lease.revoked", lease.task_id, { lease: lease.id, worker: lease.worker });
}

/** The live lease on a task. */
export const leaseOn = (db: OrgDb, taskId: string): Lease | null => db.one<Lease>(`${SELECT_LEASES} WHERE task_id = ?`, taskId) ?? null;

/** Take back the leases workers hold on what they may no longer work on: their tasks are open again at once. */
export function revokeLeases(db: OrgDb, call: OrgCall, whose: Workers, allowed: WorkLimits): void {
  const limits = allGranted(db, allowed);
  for (const lease of heldAmong(db, whose, call.now)) {
    if (allowsTask(limits, lease.queue, capabilitiesOf(lease.needs))) continue;
    takeBack(db, call, lease);
    reopen(db, call, lease.task_id, { backoff: false });
  }
}

/** Expire every lease past its time (the object's alarm runs this). Returns the expired leases. */
export function expireLeases(db: OrgDb, call: OrgCall): Lease[] {
  // Narrowed along the index; the rule itself, and the order, are expired's.
  const over = expired(db.all<Lease>(`${SELECT_LEASES} WHERE expires_at <= ?`, call.now), call.now);
  for (const lease of over) {
    endLease(db, call, lease, "expired");
    reopen(db, call, lease.task_id, { backoff: true });
    db.event(call, "lease.expired", lease.task_id, { lease: lease.id, worker: lease.worker });
  }
  return over;
}

/** When the next lease expires, for the object's alarm; null with none live. */
export function nextExpiry(db: OrgDb): number | null {
  return db.one<{ at: number | null }>("SELECT MIN(expires_at) AS at FROM leases")?.at ?? null;
}
