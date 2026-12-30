// system_run (PLAN §5.0), which a daily job calls: it checks what the organization's tables say of every
// task, and makes the digest of what happened since the last. What cannot wait for a day is done on the
// object's alarm instead. It asks for the audit snapshot too, where an owner wants them (audit.ts). A digest is kept as it was made, whatever becomes of its tasks and alerts.
import { DAY_MS, DIGEST, DIGESTS, HOUR_MS, LIST_LIMITS, parseJson, type Digest, type EventType, type InputOf, type ReplyOf } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { pageOf } from "../page.ts";
import { stored } from "../stored.ts";
import { iso } from "../time.ts";
import { snapshotSoon } from "./audit.ts";
import { alertsNow } from "./alerts.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { getForecast } from "./forecast.ts";
import { checkGraph } from "./graph.ts";
import { outstanding } from "./outstanding.ts";
import { BAD_ENDS, flowIs, inFlow, outcomeIn } from "./sets.ts";

/** How many of each a digest names. */
const NAMED = { done: 20, holding_up: 3, alerts: 20, faults: 20 } as const;

export type DigestRow = { at: number; digest_json: string };
export const toDigest = (r: DigestRow): Digest => stored(DIGEST, parseJson(r.digest_json), `the digest of ${iso(r.at)}`);

/** When all the work there is will be done; null with none, or when nobody can say. */
function doneBy(db: OrgDb, call: OrgCall): Digest["done_by"] {
  try {
    return getForecast(db, call, { organization: call.org }).done_by;
  } catch (e) {
    // There are too many tasks to forecast.
    if (e instanceof ApiError) return null;
    throw e;
  }
}

function make(db: OrgDb, call: OrgCall, from: number): Digest {
  const { now } = call;
  const flow = "FROM events e INDEXED BY events_flow";
  const since = "e.at > ? AND e.at <= ?";
  const counts = new Map(db.all<{ type: EventType; n: number }>(`SELECT e.type, COUNT(*) AS n ${flow} WHERE ${inFlow("e")} AND ${since} GROUP BY e.type`, from, now).map((r) => [r.type, r.n]));
  const done = db.all<{ id: string; title: string; importance: number }>(`SELECT DISTINCT t.id, t.title, t.importance ${flow} CROSS JOIN tasks t ON t.id = e.subject WHERE ${flowIs("task.done", "e")} AND ${since}`, from, now);
  const faults = checkGraph(db, now);
  // Whoever runs the instance is to hear of a fault in it, and not only the organization's managers.
  if (faults.length > 0) console.error(`${call.org}: checking its tasks found ${String(faults.length)} faults`, faults.slice(0, NAMED.faults));
  const { open, blockers, by_state } = outstanding(db, call, { organization: call.org });
  return {
    from: iso(from),
    until: iso(now),
    reported: counts.get("task.reported") ?? 0,
    done: counts.get("task.done") ?? 0,
    reopened: counts.get("task.reopened") ?? 0,
    cancelled: counts.get("task.cancelled") ?? 0,
    failed: db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM attempts INDEXED BY attempts_ended WHERE ended_at > ? AND ended_at <= ? AND ${outcomeIn(BAD_ENDS)}`, from, now)?.n ?? 0,
    tasks_done: done
      .sort((a, b) => b.importance - a.importance || (a.id < b.id ? -1 : 1))
      .slice(0, NAMED.done)
      .map(({ id, title }) => ({ id, title })),
    open,
    leased: by_state.find((s) => s.state === "leased")?.count ?? 0,
    holding_up: blockers.slice(0, NAMED.holding_up).map(({ task, title, holds_up }) => ({ id: task, title, holds_up })),
    alerts: alertsNow(db, NAMED.alerts).map(({ id, detector, severity, subject, explanation, first_seen }) => ({ id, detector, severity, subject, explanation, first_seen })),
    done_by: doneBy(db, call),
    faults: faults.slice(0, NAMED.faults),
  };
}

/** system_run */
export function systemRun(db: OrgDb, call: OrgCall): ReplyOf<"system_run"> {
  const { now } = call;
  const last = db.one<DigestRow>("SELECT at, digest_json FROM digests WHERE at <= ? ORDER BY at DESC LIMIT 1", now);
  if (last !== undefined && last.at > now - DIGESTS.every_h * HOUR_MS) return { already: true, digest: toDigest(last) };
  const digest = make(db, call, last === undefined ? now - DAY_MS : Math.max(last.at, now - DIGESTS.longest_days * DAY_MS));
  db.run("INSERT INTO digests (at, digest_json) VALUES (?, ?)", now, JSON.stringify(digest));
  db.run("DELETE FROM digests WHERE at < ?", now - DIGESTS.kept_days * DAY_MS);
  snapshotSoon(db, call.org, now);
  return { already: false, digest };
}

/** list_digests: a page, newest first. */
export function listDigests(db: OrgDb, _call: OrgCall, { limit = LIST_LIMITS.default, before }: InputOf<"list_digests">): ReplyOf<"list_digests"> {
  const rows = db.all<DigestRow>("SELECT at, digest_json FROM digests WHERE at < ? ORDER BY at DESC LIMIT ?", before === undefined ? Number.MAX_SAFE_INTEGER : Date.parse(before), limit + 1);
  const { page, next } = pageOf(rows, limit, (r) => iso(r.at));
  return { digests: page.map(toDigest), next };
}
