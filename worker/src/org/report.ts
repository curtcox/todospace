// Reports inside the organization (PLAN §3.3, §3.4): a worker reports its leased task done,
// decomposed or failed; anyone with the scope reports work that needs doing.
import { keysOf, type InputOf, type ReportOutcome } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { Kept } from "./answers.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { decompose, finishTask, insertTasks, newTaskFrom } from "./graph.ts";
import { checkLease, endLease, issueLease, keepLateReport, reopen, type LeaseGrant } from "./leases.ts";

type DoneInput = InputOf<"report_done">;

export type DoneReply =
  | { outcome: "done"; task: string }
  | { outcome: "decomposed"; task: string; parts: string[]; lease: LeaseGrant | null }
  | { outcome: "failed"; task: string; not_before: string | null };

/** Fields that belong to one outcome only. */
const ONLY_FOR = { parts: "decomposed", keep_first: "decomposed", failure: "failed" } as const satisfies Record<string, ReportOutcome>;

function refuseMisplaced(i: DoneInput): void {
  for (const field of keysOf(ONLY_FOR)) {
    const outcome = ONLY_FOR[field];
    if (i[field] !== undefined && i.outcome !== outcome) {
      throw new ApiError("validation_failed", `${field} goes with outcome ${outcome}, not ${i.outcome}`, { problems: [{ path: field, message: `only with outcome ${outcome}` }] });
    }
  }
  if (i.outcome === "decomposed" && i.parts === undefined) throw new ApiError("validation_failed", "a decomposition needs its parts", { problems: [{ path: "parts", message: "required with outcome decomposed" }] });
  if (i.outcome === "failed" && i.failure === undefined) throw new ApiError("validation_failed", "a failure needs its class", { problems: [{ path: "failure", message: "required with outcome failed" }] });
}

export function reportDone(db: OrgDb, call: OrgCall, i: DoneInput): DoneReply | Kept {
  refuseMisplaced(i);
  const { organization: _org, lease: leaseId, fence: _fence, ...report } = i;
  const checked = checkLease(db, call, leaseId, i.fence);
  if (!checked.ok) {
    // Too late for this lease: kept on its attempt for review, if the caller ran that attempt.
    if (checked.refused.code === "lease_lost" && keepLateReport(db, call, leaseId, report)) return new Kept(checked.refused);
    throw checked.refused;
  }
  const { lease } = checked;
  const attempt = { ...(i.effort_h !== undefined ? { effort_h: i.effort_h } : {}), ...(i.notes !== undefined ? { notes: i.notes } : {}), ...(i.evidence !== undefined ? { evidence: i.evidence } : {}) };
  endLease(db, call, lease, i.outcome, { ...attempt, ...(i.failure !== undefined ? { failure: i.failure } : {}) });

  switch (i.outcome) {
    case "done":
      finishTask(db, call, lease.task_id, "done", { lease: lease.id });
      return { outcome: "done", task: lease.task_id };
    case "decomposed": {
      const parts = decompose(db, call, lease.task_id, (i.parts ?? []).map(newTaskFrom));
      const first = parts[0];
      const ready = first !== undefined && db.one("SELECT 1 AS x FROM tasks WHERE id = ? AND state = 'open' AND unmet = 0 AND (not_before IS NULL OR not_before <= ?)", first, call.now) !== undefined;
      return { outcome: "decomposed", task: lease.task_id, parts, lease: i.keep_first === true && ready ? issueLease(db, call, first) : null };
    }
    case "failed": {
      const notBefore = reopen(db, call, lease.task_id, { backoff: true });
      db.event(call, "task.failed", lease.task_id, { lease: lease.id, class: i.failure?.class ?? null });
      return { outcome: "failed", task: lease.task_id, not_before: notBefore === null ? null : new Date(notBefore).toISOString() };
    }
  }
}

export function reportNeeded(db: OrgDb, call: OrgCall, i: InputOf<"report_needed">): { created: { id: string; key: string | null }[] } {
  const ids = insertTasks(db, call, i.tasks.map(newTaskFrom));
  return { created: ids.map((id, n) => ({ id, key: i.tasks[n]?.key ?? null })) };
}
