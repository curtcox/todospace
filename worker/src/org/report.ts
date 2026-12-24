// Reports inside the organization (PLAN §3.3, §3.4): a worker reports its leased task done,
// decomposed or failed; anyone with the scope reports work that needs doing.
import type { InputOf, ReplyOf, ReportDoneReply } from "@todospace/spec";
import { allowsTask } from "../analysis/capabilities.ts";
import { isoOrNull } from "../time.ts";
import { Kept } from "./answers.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { newTaskFrom, possibleDuplicate, reportTasks } from "./adding.ts";
import { checkLease, endLease, issueLease, keepLateReport, reopen } from "./leases.ts";
import { afterBadEnd, afterReport, changeForRetry, complete, split } from "./rules.ts";
import { requireApproval } from "./queues.ts";
import { taskView } from "./views.ts";
import { allGranted } from "./vocabulary.ts";

type DoneInput = InputOf<"report_done">;

export function reportDone(db: OrgDb, call: OrgCall, i: DoneInput): ReportDoneReply | Kept {
  const { organization: _org, lease: leaseId, fence: _fence, ...report } = i;
  const checked = checkLease(db, call, leaseId, i.fence);
  if (!checked.ok) {
    // Too late for this lease: kept on its attempt for review, if the caller ran that attempt.
    if (checked.refused.code === "lease_lost" && keepLateReport(db, call, leaseId, report)) return new Kept(checked.refused);
    throw checked.refused;
  }
  const { lease } = checked;
  // Failing needs none: the task is still to be done.
  if (i.outcome !== "failed") requireApproval(db, call, lease.queue);
  const attempt = { ...(i.effort_h !== undefined ? { effort_h: i.effort_h } : {}), ...(i.notes !== undefined ? { notes: i.notes } : {}), ...(i.evidence !== undefined ? { evidence: i.evidence } : {}) };
  endLease(db, call, lease, i.outcome, { ...attempt, ...(i.outcome === "failed" ? { failure: i.failure } : {}) });

  switch (i.outcome) {
    case "done":
      complete(db, call, lease, i);
      return { outcome: "done", task: lease.task_id };
    case "decomposed": {
      const { task, parts } = split(db, call, lease, i.parts.map(newTaskFrom));
      const first = parts[0];
      const kept = i.keep_first === true && first !== undefined ? taskView(db, first, call.now) : null;
      const theirs = kept !== null && kept.view === "ready" && allowsTask(allGranted(db, call), kept.queue, kept.needs);
      return { outcome: "decomposed", task, parts, lease: theirs ? issueLease(db, call, kept.id) : null };
    }
    case "failed": {
      const notBefore = reopen(db, call, lease.task_id, { backoff: true });
      db.event(call, "task.failed", lease.task_id, { lease: lease.id, class: i.failure.class });
      const changed = changeForRetry(db, call, lease.task_id, i.retry);
      return { outcome: "failed", task: lease.task_id, not_before: isoOrNull(notBefore), changed, added: afterBadEnd(db, call, lease.task_id) };
    }
  }
}

export function reportNeeded(db: OrgDb, call: OrgCall, i: InputOf<"report_needed">): ReplyOf<"report_needed"> {
  const reported = reportTasks(db, call, i.tasks.map(newTaskFrom));
  afterReport(db, call, reported.filter((r) => !r.existing).map((r) => r.id));
  return { created: reported.map(({ id, task, existing, state }) => ({ id, key: task.key ?? null, existing, state, possible_duplicate_of: existing ? null : possibleDuplicate(db, id, task.title) })) };
}
