// Reports inside the organization (PLAN §3.3, §3.4): a worker reports its leased task done,
// decomposed or failed; anyone with the scope reports work that needs doing.
import { capabilitiesOf, defined, type InputOf, type ReplyOf, type ReportDoneReply } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { isoOrNull } from "../time.ts";
import { Kept } from "./answers.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { newTaskFrom, possibleDuplicate, reportTasks } from "./adding.ts";
import { checkLease, endLease, findLease, isAmong, issueLease, keepLateReport, leaseOn, reopen } from "./leases.ts";
import { afterBadEnd, afterReport, changeForRetry, complete, split } from "./rules.ts";
import { requireMayReport } from "./outsiders.ts";
import { requireLinks } from "./evidence.ts";
import { answerTo } from "./results.ts";
import { requireApproval } from "./queues.ts";
import { isWorkable } from "./sets.ts";
import { isHeld, requireNotFinished, wasSplit } from "./upkeep.ts";
import { taskView } from "./views.ts";
import { mayWork, requireGranted, requireTheirs } from "./vocabulary.ts";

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
  if (i.outcome !== "failed") {
    requireTheirs(db, call, capabilitiesOf(lease.needs));
    requireApproval(db, call, lease.queue);
  }
  requireLinks(i.evidence);
  const attempt = defined({ effort_h: i.effort_h, notes: i.notes, evidence: i.evidence });
  const result = i.outcome === "done" ? answerTo(db, lease.task_id, i.result) : undefined;
  endLease(db, call, lease, i.outcome, { ...attempt, ...defined({ result }), ...(i.outcome === "failed" ? { failure: i.failure } : {}) });

  switch (i.outcome) {
    case "done":
      complete(db, call, lease, { ...attempt, ...defined({ result }) });
      return { outcome: "done", task: lease.task_id };
    case "decomposed": {
      const { task, parts } = split(db, call, lease, i.parts.map(newTaskFrom));
      const first = parts[0];
      const kept = i.keep_first === true && first !== undefined ? taskView(db, first, call.now) : null;
      const theirs = kept !== null && kept.view === "ready" && mayWork(db, call)(kept.queue, kept.needs);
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

/**
 * finish_task: a task's work was done by someone who was not given it. Whoever could be given it may say
 * so. It is an attempt like any other, begun and ended at once, unless a worker on the same account
 * holds the task, whose attempt it then ends: a pull request often merges while its author still does.
 */
export function finishTask(db: OrgDb, call: OrgCall, { task: id, result, notes, evidence }: InputOf<"finish_task">): ReplyOf<"finish_task"> {
  const { state, view, queue, needs } = taskView(db, id, call.now);
  requireQueue(call, queue);
  requireGranted(db, call, needs);
  requireNotFinished({ id, state });
  if (state === "reported") throw new ApiError("conflict", `${id} is not accepted yet: accept_task does that`, { reason: "not_accepted" });
  if (!isWorkable(state)) throw wasSplit(id, "it is done once they are");
  if (view === "blocked") throw new ApiError("conflict", `${id} still waits for something: explain_task says what`, { reason: "task_waits" });
  const held = leaseOn(db, id);
  if (held !== null && call.others !== true && !isAmong({ member: call.member ?? call.actor }, held.worker)) throw isHeld(id, "it is for them or an owner to finish", { worker: held.worker });
  requireApproval(db, call, queue);
  const lease = held ?? findLease(db, issueLease(db, call, id, true).id);
  if (lease === null) throw new Error(`no lease on ${id}`);
  requireLinks(evidence);
  const report = defined({ result: answerTo(db, id, result), notes, evidence });
  endLease(db, call, lease, "done", report);
  complete(db, call, lease, report);
  return { finished: id };
}

export function reportNeeded(db: OrgDb, call: OrgCall, i: InputOf<"report_needed">): ReplyOf<"report_needed"> {
  requireMayReport(db, call, i.tasks);
  const reported = reportTasks(db, call, i.tasks.map(newTaskFrom));
  afterReport(db, call, reported.filter((r) => !r.existing).map((r) => r.id));
  return { created: reported.map(({ id, task, existing, state }) => ({ id, key: task.key ?? null, existing, state, possible_duplicate_of: existing || call.outsider === true ? null : possibleDuplicate(db, id, task.title) })) };
}
