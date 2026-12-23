// ask_for_work inside the organization (PLAN §3.1, §5.7): what the worker holds and what is ready,
// handed to the pure choice (worker/src/analysis/assign.ts), then a lease issued or resumed.
import type { AskReply, InputOf } from "@todospace/spec";
import { chooseWork } from "../analysis/assign.ts";
import { notGranted } from "../analysis/capabilities.ts";
import { allowsQueue } from "../analysis/queues.ts";
import { ApiError } from "../errors.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { fitFor } from "./fit.ts";
import { grantFor, heldBy, issueLease } from "./leases.ts";
import { readyTasks, scoreNow } from "./order.ts";
import { pausedNow } from "./pause.ts";
import { wipPolicy } from "./policies.ts";
import { taskView } from "./views.ts";
import { allGranted, allOf } from "./vocabulary.ts";
import { noteAsk } from "./workers.ts";

/** Refuse an offer of what the caller has not been granted (PLAN §5.5), rather than pass over it: a worker that thinks it offers it would wait for nothing. */
function requireGranted(db: OrgDb, { queues, capabilities }: OrgCall, offered: readonly string[]): void {
  const beyond = notGranted(allGranted(db, { queues, capabilities }).capabilities, offered);
  if (beyond.length === 0) return;
  const may = capabilities?.length ? `, only ${capabilities.join(", ")}` : ", nor anything else";
  throw new ApiError("forbidden", `you may not offer ${beyond.join(", ")} here${may}`, { reason: "capability_not_granted", not_granted: beyond, capabilities });
}

export function askForWork(db: OrgDb, call: OrgCall, input: InputOf<"ask_for_work">): AskReply {
  const status = input.status ?? {};
  for (const queue of input.queues ?? []) requireQueue(call, queue);
  requireGranted(db, call, status.capabilities ?? []);
  const queues = input.queues ?? call.queues;
  noteAsk(db, call, input.status);
  const policy = wipPolicy(db);
  const held = heldBy(db, call.actor, call.now);
  const { fit, why: suits } = fitFor(db, call);
  const choice = chooseWork(
    {
      now: call.now,
      paused: pausedNow(db) !== null,
      offered: allOf(db, status.capabilities ?? []),
      ...(queues !== null ? { queues } : {}),
      ...(status.max_effort_h !== undefined ? { max_effort_h: status.max_effort_h } : {}),
      ...(status.available_until !== undefined ? { available_until: Date.parse(status.available_until) } : {}),
      limit: Math.min(status.max_tasks ?? policy.per_worker, policy.per_worker_max),
    },
    held.map((l) => ({ lease: l.id, issued_at: l.issued_at, reachable: allowsQueue(call.queues, l.queue) })),
    readyTasks(db, call.now),
    fit,
  );
  switch (choice.kind) {
    case "wait":
      return { outcome: "try_again_later", retry_after_s: choice.retry_after_s, reason: choice.reason };
    case "resume": {
      const lease = held.find((l) => l.id === choice.lease);
      if (lease === undefined) throw new Error(`chose a lease ${choice.lease} the worker does not hold`);
      return { outcome: "task", lease: grantFor(db, lease), task: { ...taskView(db, lease.task_id, call.now), why: "you already hold this task, and are at your WIP limit" }, resumed: true };
    }
    case "lease": {
      const why = `first of the ready tasks you can do: ${scoreNow(db, choice.task, call.now).why}${suits(choice.task)}`;
      return { outcome: "task", lease: issueLease(db, call, choice.task), task: { ...taskView(db, choice.task, call.now), why }, resumed: false };
    }
  }
}
