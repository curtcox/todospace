// People who are no members of a public organization (PLAN §2.5): what they may report to it, how much, and
// those an owner has blocked. Whether they may call at all is decided in worker/src/directory/access.ts.
import { DAY_MS, DEFAULT_QUEUE, FROM_OUTSIDERS, defined, keysOf, type BlockedReporter, type InputOf, type NewTaskInput, type ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { memberOf } from "./leases.ts";
import { ACCEPTED_STATES, stateIn } from "./sets.ts";
import { unknownTask } from "./graph.ts";
import { rulePolicy } from "./policies.ts";
import { openToOutsiders } from "./queues.ts";

export type BlockedRow = { reporter: string; reason: string | null; blocked_by: string; blocked_at: number };
export const BLOCKED_COLUMNS = "reporter, reason, blocked_by, blocked_at";
export const toBlocked = (r: BlockedRow): BlockedReporter => ({ ...r, blocked_at: iso(r.blocked_at) });

/** What outsiders reported in the last day. */
interface Lately {
  n: number;
  /** When the first of them was. */
  since: number;
}

/** Refuse more tasks than so many a day. */
function requireUnder(limit: number, whom: string, lately: readonly Lately[], more: number, now: number): void {
  if (more > limit) throw new ApiError("forbidden", limit === 0 ? `this organization takes no reports from ${whom}` : `this organization takes at most ${String(limit)} tasks a day from ${whom}`, { reason: "outsider_limit", limit });
  if (lately.reduce((sum, { n }) => sum + n, 0) + more <= limit) return;
  const since = Math.min(...lately.map((l) => l.since));
  throw new ApiError("rate_limited", `this organization takes at most ${String(limit)} tasks a day from ${whom}, and has had them`, { retry_after_s: Math.ceil((since + DAY_MS - now) / 1000), limit });
}

/** Refuse what someone who is no member may not report. Everyone else may. */
export function requireMayReport(db: OrgDb, call: OrgCall, tasks: readonly NewTaskInput[]): void {
  if (call.outsider !== true) return;
  const reporter = memberOf(call.actor);
  const blocked = db.one<{ reason: string | null }>("SELECT reason FROM blocked_reporters WHERE reporter = ?", reporter);
  if (blocked !== undefined) throw new ApiError("forbidden", `an owner has blocked ${reporter} from reporting work here${blocked.reason === null ? "" : `: ${blocked.reason}`}`, { reason: "reporter_blocked" });
  const [task, more] = tasks;
  if (task === undefined || more !== undefined) throw new ApiError("validation_failed", "someone who is no member reports one task at a time", { reason: "one_at_a_time" });
  const given = keysOf(defined(task)).filter((f) => !FROM_OUTSIDERS.some((may) => may === f));
  if (given.length > 0) throw new ApiError("validation_failed", `only members may give a task's ${given.join(", ")}: leave it out`, { reason: "fields_for_members", fields: given });
  const open = openToOutsiders(db);
  const { queue = DEFAULT_QUEUE } = task;
  if (!open.includes(queue)) throw new ApiError("forbidden_queue", open.length === 0 ? "this organization takes no reports from people who are no members" : `people who are no members may report work only to ${open.join(", ")}`, { queue, queues: open });
  const { outsider_a_day, outsiders_a_day } = rulePolicy(db);
  const lately = db.all<{ outsider: string; n: number; since: number }>("SELECT outsider, COUNT(*) AS n, MIN(created_at) AS since FROM tasks WHERE outsider IS NOT NULL AND created_at > ? GROUP BY outsider", call.now - DAY_MS);
  requireUnder(outsider_a_day, "one person who is no member", lately.filter((l) => l.outsider === reporter), tasks.length, call.now);
  requireUnder(outsiders_a_day, "people who are no members", lately, tasks.length, call.now);
}

/** Refuse an outsider a task they did not report. They are not told whether there is one. */
export function requireOwn(db: OrgDb, call: OrgCall, id: string): void {
  if (call.outsider !== true || db.one("SELECT 1 AS yes FROM tasks WHERE id = ? AND outsider = ?", id, memberOf(call.actor)) !== undefined) return;
  throw unknownTask(`no task ${id} that you reported`, id);
}

/** An outsider's call to cancel what they, with whichever agent, reported, which they may until it is accepted. */
export function asWaiting(db: OrgDb, call: OrgCall, id: string): OrgCall {
  requireOwn(db, call, id);
  if (db.one(`SELECT 1 AS yes FROM tasks WHERE id = ? AND ${stateIn(ACCEPTED_STATES)}`, id) !== undefined) throw new ApiError("conflict", `an owner has accepted ${id}: it is theirs to cancel now`, { reason: "accepted" });
  return { ...call, others: true };
}

/** list_blocked_reporters */
export const listBlockedReporters = (db: OrgDb): ReplyOf<"list_blocked_reporters"> => ({ blocked: db.all<BlockedRow>(`SELECT ${BLOCKED_COLUMNS} FROM blocked_reporters ORDER BY reporter`).map(toBlocked) });

/** block_reporter. An agent's id blocks whoever it works for. */
export function blockReporter(db: OrgDb, call: OrgCall, { reporter, reason }: InputOf<"block_reporter">): ReplyOf<"block_reporter"> {
  const row: BlockedRow = { reporter: memberOf(reporter), reason: reason ?? null, blocked_by: call.actor, blocked_at: call.now };
  db.run(`INSERT OR REPLACE INTO blocked_reporters (${BLOCKED_COLUMNS}) VALUES (?, ?, ?, ?)`, row.reporter, row.reason, row.blocked_by, row.blocked_at);
  db.event(call, "reporter.blocked", row.reporter, defined({ reason }));
  return toBlocked(row);
}

/** unblock_reporter */
export function unblockReporter(db: OrgDb, call: OrgCall, { reporter }: InputOf<"unblock_reporter">): ReplyOf<"unblock_reporter"> {
  const member = memberOf(reporter);
  if (db.one("DELETE FROM blocked_reporters WHERE reporter = ? RETURNING reporter", member) === undefined) throw new ApiError("not_found", `${member} is not blocked`, { reason: "not_blocked" });
  db.event(call, "reporter.unblocked", member);
  return { unblocked: member };
}
