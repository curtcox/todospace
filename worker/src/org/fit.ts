// How tasks suit the worker asking (PLAN §5.3): what it worked on lately, and who else is about that
// could take a task instead. worker/src/analysis/assign.ts says what comes of it.
import { HOUR_MS, capabilitiesOf, type AttemptOutcome } from "@todospace/spec";
import type { Fit } from "../analysis/assign.ts";
import { rulesThat } from "../analysis/rules.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { parentOf } from "./graph.ts";
import { scoringPolicy } from "./policies.ts";
import { BAD_ENDS, endedBadly, endedWell, outcomeIn, outcomeIs } from "./sets.ts";
import { askedSince } from "./workers.ts";

/** How many of a worker's latest attempts count as what it knows. */
const LATELY = 50;

type Attempt = { task_id: string; parent: string | null; outcome: AttemptOutcome | null; ended_at: number | null };

interface TaskFit {
  fit: Fit;
  /** Why a task suits the worker more than its score says; "" when it does not. */
  why: (task: string) => string;
}

/** For the worker calling, by the organization's scoring policy. */
export function fitFor(db: OrgDb, call: OrgCall): TaskFit {
  const { affinity, rare, avoid_failed_h } = scoringPolicy(db);
  const lately = db.all<Attempt>(
    "SELECT a.task_id, t.parent, a.outcome, a.ended_at FROM attempts a CROSS JOIN tasks t ON t.id = a.task_id WHERE a.worker = ? ORDER BY a.rowid DESC LIMIT ?",
    call.actor,
    LATELY,
  );
  /** The tasks it split, and those it did a part of. */
  const known = new Set(lately.filter((a) => endedWell(a.outcome)).flatMap((a) => [a.task_id, ...(a.parent === null ? [] : [a.parent])]));
  const since = call.now - avoid_failed_h * HOUR_MS;
  const failed = new Set(lately.filter((a) => endedBadly(a.outcome) && (a.ended_at ?? 0) > since).map((a) => a.task_id));
  const others = askedSince(db, call.now - HOUR_MS).filter((w) => w.worker !== call.actor);
  const able = (needs: string) => others.filter((w) => capabilitiesOf(needs).every((n) => w.offers.includes(n)));

  const knows = (task: string): boolean => {
    if (known.size === 0) return false;
    const parent = parentOf(db, task);
    return parent !== null && known.has(parent);
  };
  /** Whether a task is a review of what the worker did, or did a part of. */
  const reviewsOwn = (task: string): boolean =>
    db.one(
      `SELECT 1 AS yes FROM tasks r CROSS JOIN attempts a WHERE r.id = ? AND r.origin IN (SELECT value FROM json_each(?)) AND ${outcomeIs("done", "a")} AND a.worker = ?
         AND a.task_id IN (SELECT r.related_to UNION ALL SELECT id FROM tasks WHERE parent = r.related_to AND origin IS NULL) LIMIT 1`,
      task,
      JSON.stringify(rulesThat((r) => r.by_another)),
      call.actor,
    ) !== undefined;
  /** Whether someone else could take a task this worker failed, who has not lately failed it too. */
  const elsewhere = (task: string, needs: string): boolean => {
    const tried = db.all<{ worker: string }>(`SELECT worker FROM attempts WHERE task_id = ? AND ${outcomeIn(BAD_ENDS)} AND ended_at > ?`, task, since).map((a) => a.worker);
    return able(needs).some((w) => !tried.includes(w.worker));
  };
  const onlyThem = (needs: string): boolean => needs !== "" && able(needs).length === 0;
  const gain = (share: number) => Math.log2(1 + share);

  return {
    fit: ({ needs }) => {
      const alone = onlyThem(needs) ? gain(rare) : 0;
      return {
        most: alone + (known.size === 0 ? 0 : gain(affinity)),
        of: (task) => ({ bonus: alone + (knows(task) ? gain(affinity) : 0), avoid: (failed.has(task) && elsewhere(task, needs)) || reviewsOwn(task) }),
      };
    },
    why: (task) => {
      const needs = db.one<{ needs: string }>("SELECT needs FROM tasks WHERE id = ?", task)?.needs ?? "";
      return `${affinity > 0 && knows(task) ? ", and you worked on the task it is a part of" : ""}${rare > 0 && onlyThem(needs) ? ", and nobody else about offers what it needs" : ""}`;
    },
  };
}
