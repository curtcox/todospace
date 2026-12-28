// ask_for_work inside the organization (PLAN §3.1, §5.7): what the worker holds and what is ready,
// handed to the pure choice (worker/src/analysis/assign.ts), then a lease issued or resumed.
import { defined, type AskReply, type InputOf, type ReplyOf } from "@todospace/spec";
import { chooseWork } from "../analysis/assign.ts";
import { allowsQueue } from "../analysis/queues.ts";
import { requireQueue, type OrgCall, type OrgDb } from "./db.ts";
import { fitFor } from "./fit.ts";
import { grantFor, heldBy, issueLease } from "./leases.ts";
import { readyTasks, scoreNow } from "./order.ts";
import { taskToDo } from "./results.ts";
import { requireGranted, whoCalls } from "./vocabulary.ts";
import { askOf, sleep } from "./waking.ts";
import { noteAsk } from "./workers.ts";

/** list_my_leases: the caller's live leases, in the queues they may work in, longest held first. */
export function myLeases(db: OrgDb, call: OrgCall): ReplyOf<"list_my_leases"> {
  const held = heldBy(db, call.actor, call.now).filter((l) => allowsQueue(call.queues, l.queue)).sort((a, b) => a.issued_at - b.issued_at);
  return { leases: held.map((l) => ({ lease: grantFor(db, l), task: taskToDo(db, l.task_id, call.now) })) };
}

export function askForWork(db: OrgDb, call: OrgCall, input: InputOf<"ask_for_work">): AskReply {
  const status = input.status ?? {};
  for (const queue of input.queues ?? []) requireQueue(call, queue);
  requireGranted(db, call, status.capabilities ?? []);
  const queues = input.queues ?? call.queues;
  noteAsk(db, call, input.status);
  const held = heldBy(db, call.actor, call.now);
  const { fit, why: suits } = fitFor(db, call);
  const choice = chooseWork(
    askOf(db, { status, queues }, whoCalls(call), call.now),
    held.map((l) => ({ lease: l.id, issued_at: l.issued_at, reachable: allowsQueue(call.queues, l.queue) })),
    readyTasks(db, call.now),
    fit,
  );
  switch (choice.kind) {
    case "wait": {
      const wake = input.wake === true ? sleep(db, call, { status, queues }, choice) : undefined;
      return { outcome: "try_again_later", retry_after_s: choice.retry_after_s, reason: choice.reason, ...defined({ wake }) };
    }
    case "resume": {
      const lease = held.find((l) => l.id === choice.lease);
      if (lease === undefined) throw new Error(`chose a lease ${choice.lease} the worker does not hold`);
      return { outcome: "task", lease: grantFor(db, lease), task: { ...taskToDo(db, lease.task_id, call.now), why: "you already hold this task, and are at your WIP limit" }, resumed: true };
    }
    case "lease": {
      const why = `first of the ready tasks you can do: ${scoreNow(db, choice.task, call.now).why}${suits(choice.task)}`;
      return { outcome: "task", lease: issueLease(db, call, choice.task), task: { ...taskToDo(db, choice.task, call.now), why }, resumed: false };
    }
  }
}
