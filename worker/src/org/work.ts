// ask_for_work inside the organization (PLAN §3.1, §5.7): what the worker holds and what is ready,
// handed to the pure choice (worker/src/analysis/assign.ts), then a lease issued or resumed.
import type { InputOf, TryAgainReason } from "@todospace/spec";
import { chooseWork, type Candidate } from "../analysis/assign.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { grantFor, heldBy, issueLease, type LeaseGrant } from "./leases.ts";
import { wipPolicy } from "./policies.ts";
import { taskView, type TaskView } from "./views.ts";

export type AskReply =
  | { outcome: "task"; lease: LeaseGrant; task: TaskView & { why: string }; resumed: boolean }
  | { outcome: "try_again_later"; retry_after_s: number; reason: TryAgainReason };

export function askForWork(db: OrgDb, call: OrgCall, input: InputOf<"ask_for_work">): AskReply {
  const status = input.status ?? {};
  const policy = wipPolicy(db);
  const held = heldBy(db, call.actor);
  const candidates = db.all<Candidate & Record<string, number | string | null>>(
    "SELECT id, queue, needs, importance, created_at, est_p50_h, not_before FROM tasks WHERE state = 'open' AND unmet = 0",
  );
  const choice = chooseWork(
    {
      now: call.now,
      offered: status.capabilities ?? [],
      ...(input.queues !== undefined ? { queues: input.queues } : {}),
      ...(status.max_effort_h !== undefined ? { max_effort_h: status.max_effort_h } : {}),
      ...(status.available_until !== undefined ? { available_until: Date.parse(status.available_until) } : {}),
      limit: Math.min(status.max_tasks ?? policy.per_worker, policy.per_worker_max),
    },
    held.map((l) => ({ lease: l.id, issued_at: l.issued_at })),
    candidates,
  );
  switch (choice.kind) {
    case "wait":
      return { outcome: "try_again_later", retry_after_s: choice.retry_after_s, reason: choice.reason };
    case "resume": {
      const lease = held.find((l) => l.id === choice.lease);
      if (lease === undefined) throw new Error(`chose a lease ${choice.lease} the worker does not hold`);
      return { outcome: "task", lease: grantFor(db, lease), task: { ...taskView(db, lease.task_id), why: "you already hold this task, and are at your WIP limit" }, resumed: true };
    }
    case "lease":
      return { outcome: "task", lease: issueLease(db, call, choice.task), task: { ...taskView(db, choice.task), why: choice.why }, resumed: false };
  }
}
