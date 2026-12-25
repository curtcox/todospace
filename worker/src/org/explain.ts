// Why the organization's tasks go in the order they do (PLAN §5.3): explaining one, and changing
// the policy that orders them all, with what comes first under it.
import type { Explanation, InputOf, ReplyOf, TaskState, TaskView } from "@todospace/spec";
import { DAY_MS, POLICY_ORDER } from "@todospace/spec";
import { requireInOrder } from "../errors.ts";
import { findings } from "./facts.ts";
import { iso, isoOrNull } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { firstReady, markAll, scoreNow } from "./order.ts";
import { pausedNow } from "./pause.ts";
import { policyView, scoringPolicy, writePolicy } from "./policies.ts";
import { wouldAdd } from "./rules.ts";
import { unsatisfied } from "./sets.ts";
import { taskView } from "./views.ts";

/** How many tasks each answer names. */
const SHOWN = { waits_for: 100, first: 20 } as const;

const counted = (n: number, what: string): string[] => (n === 0 ? [] : [`${String(n)} ${what}${n === 1 ? "" : "s"}`]);

/** Why a task can be given to a worker now, or why not. */
function because(db: OrgDb, t: TaskView, waiting: { tasks: number; outside: number }): string {
  switch (t.state) {
    case "open":
      if (waiting.tasks + waiting.outside > 0) return `it waits for ${[...counted(waiting.tasks, "unfinished task"), ...counted(waiting.outside, "thing").map((s) => `${s} outside the organization`)].join(" and ")}`;
      if (t.view === "later") return `it is not to start before ${t.not_before ?? "a later time"}`;
      return `it is ready${pausedNow(db) === null ? "" : ", though the organization is paused"}, for a worker in the queue ${t.queue}${t.needs.length > 0 ? ` who offers ${t.needs.join(", ")}` : ""}`;
    case "leased": {
      const lease = db.one<{ worker: string; expires_at: number }>("SELECT worker, expires_at FROM leases WHERE task_id = ?", t.id);
      return lease === undefined ? "a worker holds it" : `${lease.worker} holds it, until ${iso(lease.expires_at)} unless they extend it`;
    }
    case "decomposed":
      return "its work is in its parts: it is done when they all are";
    case "reported":
      return "someone who is no member reported it, and an owner is yet to accept it";
    case "done":
    case "failed":
    case "cancelled":
      return `it is ${t.state}`;
  }
}

/** explain_task */
export function explainTask(db: OrgDb, id: string, now: number): Explanation {
  const t = taskView(db, id, now);
  const unmet = `FROM edges e JOIN tasks p ON p.id = e.after_id WHERE e.task_id = ? AND ${unsatisfied("p")}`;
  const outside = "FROM edges e JOIN externals x ON x.id = e.after_id WHERE e.task_id = ? AND x.happened_at IS NULL";
  const count = (from: string) => db.one<{ n: number }>(`SELECT COUNT(*) AS n ${from}`, id)?.n ?? 0;
  const waits_for = db.all<{ id: string; title: string; state: TaskState }>(`SELECT p.id, p.title, p.state ${unmet} ORDER BY e.after_id LIMIT ${String(SHOWN.waits_for)}`, id);
  const external = db.all<{ id: string; source: string; external_id: string }>(`SELECT x.id, x.source, x.external_id ${outside} ORDER BY e.after_id LIMIT ${String(SHOWN.waits_for)}`, id);
  const score = t.state === "open" ? scoreNow(db, id, now) : null;
  return {
    task: id,
    state: t.state,
    view: t.view,
    because: because(db, t, { tasks: count(unmet), outside: count(outside) }),
    waits_for,
    waits_for_external: external.map((x) => ({ id: x.id, external: { source: x.source, id: x.external_id } })),
    // The key leaves out the time that has passed, which is the same for every task: put it back.
    // It doubles with waiting, so a task years old could pass the largest number there is.
    score: score && { value: Math.min(Number.MAX_VALUE, 2 ** (score.key + now / (scoringPolicy(db).aging_days * DAY_MS))), why: score.why, changes_at: isoOrNull(score.until) },
  };
}

/** set_policy. Under a new scoring policy every score is worked out again, here rather than at some worker's next ask. */
export function setPolicy(db: OrgDb, call: OrgCall, { organization: _org, kind, ...settings }: InputOf<"set_policy">): ReplyOf<"set_policy"> {
  writePolicy(db, call, kind, settings);
  const view = policyView(db, kind);
  for (const [low, high] of POLICY_ORDER[kind]) requireInOrder([low, view.settings[low] ?? 0], [high, view.settings[high] ?? 0]);
  if (kind !== "scoring") return { ...view, first: [], would_add: kind === "rule" ? wouldAdd(db) : [], would_alert: kind === "detector" ? findings(db, call).found : [] };
  markAll(db);
  return { ...view, would_add: [], would_alert: [], first: firstReady(db, call.now, SHOWN.first).map((id) => ({ id, title: taskView(db, id, call.now).title, why: scoreNow(db, id, call.now).why })) };
}
