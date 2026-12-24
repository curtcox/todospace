// Watching the organization for what is wrong (PLAN §5.9, §5.10): the object's alarm counts what the
// detectors (worker/src/analysis/detect.ts) look at, and keeps an alert for each thing they find,
// open until someone has seen it or it is no longer so.
import { DAY_MS, HOUR_MS, LIST_LIMITS, MINUTE_MS, type AlertSeverity, type AlertState, type AlertView, type Detector, type Finding, type InputOf, type ReplyOf } from "@todospace/spec";
import { detect, type Waiting } from "../analysis/detect.ts";
import { ApiError } from "../errors.ts";
import { newId } from "../ids.ts";
import { pageOf } from "../page.ts";
import { iso, isoOrNull } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { pausedNow } from "./pause.ts";
import { detectorPolicy } from "./policies.ts";
import { BAD_ENDS, OUTSTANDING_STATES, READY, WORKABLE_STATES, outcomeIn, startsBy, stateIn } from "./sets.ts";
import { askedSince } from "./workers.ts";

/** How soon after a change to look, and how often without one, since time passing can be what is wrong. */
const WATCH = { after_change: 10 * MINUTE_MS, otherwise: HOUR_MS } as const;
/** How long counts of open tasks are kept: as long as growth may be measured over. */
const COUNTS_KEPT = 30 * DAY_MS;
/** How many failing tasks are alerts of their own, the worst first. */
const FAILING_SHOWN = 100;

const countOpen = (db: OrgDb): number => db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM tasks WHERE ${stateIn(OUTSTANDING_STATES)}`)?.n ?? 0;
type Count = { at: number; n: number };
/** The last count from then or before. */
const countAt = (db: OrgDb, at: number): Count | undefined => db.one<Count>("SELECT at, n FROM open_counts WHERE at <= ? ORDER BY at DESC LIMIT 1", at);

/** The ready tasks that nothing has happened to since then. */
const waitingSince = (db: OrgDb, call: OrgCall, since: number): Waiting[] =>
  db.all<Waiting>(
    `SELECT queue, needs, COUNT(*) AS n FROM tasks WHERE ${READY} AND updated_at <= ?1 AND ${startsBy("?1")} GROUP BY queue, needs`,
    Math.min(since, call.now),
  );

/** What the detectors find wrong now, by the policy in force. */
export function findings(db: OrgDb, call: OrgCall): Finding[] {
  const policy = detectorPolicy(db);
  const ago = (h: number) => call.now - h * HOUR_MS;
  const failed = policy.failing_after === 0 ? [] : db.all<{ id: string; title: string; n: number }>(
    `SELECT t.id, t.title, (SELECT COUNT(*) FROM attempts a WHERE a.task_id = t.id AND ${outcomeIn(BAD_ENDS, "a")}) AS n
     FROM tasks t WHERE ${stateIn(WORKABLE_STATES, "t")} AND t.attempts >= ?`,
    policy.failing_after,
  );
  return detect(
    {
      paused: pausedNow(db) !== null,
      offers: askedSince(db, ago(policy.active_h)).map((w) => w.offers),
      waited: { unassignable: waitingSince(db, call, ago(policy.unassignable_h)), untaken: waitingSince(db, call, ago(policy.untaken_h)) },
      failed: failed.sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1)).slice(0, FAILING_SHOWN),
      open: { now: countOpen(db), before: countAt(db, ago(policy.growth_h))?.n ?? null },
    },
    policy,
  );
}

export type AlertRow = { id: string; detector: Detector; severity: AlertSeverity; subject: string | null; dedup_key: string; state: AlertState; first_seen: number; last_seen: number; count: number; explanation: string; muted_until: number | null };
export const ALERT_COLUMNS = "id, detector, severity, subject, dedup_key, state, first_seen, last_seen, count, explanation, muted_until";
export const toAlert = (r: AlertRow): AlertView => ({ id: r.id, detector: r.detector, severity: r.severity, subject: r.subject, explanation: r.explanation, state: r.state, first_seen: iso(r.first_seen), last_seen: iso(r.last_seen), times: r.count, muted_until: isoOrNull(r.muted_until) });
const RESOLVED = "resolved" satisfies AlertState;
const LIVE = `state <> '${RESOLVED}'`;

/** Something found: a new alert, or the one there is, open again if it had resolved or its mute is over. */
function raise(db: OrgDb, call: OrgCall, f: Finding): string {
  const key = JSON.stringify([f.detector, f.subject]);
  const was = db.one<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE dedup_key = ?`, key);
  if (was === undefined) {
    const id = newId("alert", call.now);
    db.run("INSERT INTO alerts (id, detector, severity, subject, dedup_key, state, first_seen, last_seen, explanation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, f.detector, f.severity, f.subject, key, "open" satisfies AlertState, call.now, call.now, f.explanation);
    db.event(call, "alert.opened", id, { detector: f.detector, subject: f.subject });
    return id;
  }
  const back = was.state === RESOLVED;
  const opens = back || (was.state === "muted" && (was.muted_until ?? 0) <= call.now);
  db.run("UPDATE alerts SET explanation = ?, severity = ?, last_seen = ? WHERE id = ?", f.explanation, f.severity, call.now, was.id);
  if (opens) {
    db.run("UPDATE alerts SET state = ?, muted_until = NULL, first_seen = ?, count = ? WHERE id = ?", "open" satisfies AlertState, back ? call.now : was.first_seen, was.count + (back ? 1 : 0), was.id);
    db.event(call, "alert.opened", was.id, { detector: f.detector, subject: f.subject });
  }
  return was.id;
}

/** Look for what is wrong, and set when to look again. */
function watch(db: OrgDb, call: OrgCall): void {
  const found = findings(db, call);
  const open = countOpen(db);
  db.run("INSERT OR REPLACE INTO open_counts (at, n) VALUES (?, ?)", call.now, open);
  // The last count before the time growth is measured from is kept, however old.
  const from = countAt(db, call.now - detectorPolicy(db).growth_h * HOUR_MS)?.at ?? 0;
  db.run("DELETE FROM open_counts WHERE at < ?", Math.min(from, call.now - COUNTS_KEPT));

  const so = new Set(found.map((f) => raise(db, call, f)));
  let live = so.size;
  for (const a of db.all<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE ${LIVE}`)) {
    if (so.has(a.id)) continue;
    // A mute holds for its time, should it come and go meanwhile.
    if (a.state === "muted" && (a.muted_until ?? 0) > call.now) {
      live++;
      continue;
    }
    db.run("UPDATE alerts SET state = ?, muted_until = NULL WHERE id = ?", RESOLVED, a.id);
    db.event(call, "alert.resolved", a.id, { detector: a.detector, subject: a.subject });
  }
  db.run("UPDATE organization SET watch_at = ?", open + live === 0 ? null : call.now + WATCH.otherwise);
}

/** When to look next; null with nothing to look for until something changes. */
export const nextWatch = (db: OrgDb): number | null => db.one<{ watch_at: number | null }>("SELECT watch_at FROM organization")?.watch_at ?? null;

/** Look, if it is time to. */
export function watchIfDue(db: OrgDb, call: OrgCall): void {
  const at = nextWatch(db);
  if (at !== null && at <= call.now) watch(db, call);
}

/** Something changed: look soon. A change that comes when that is set already writes nothing. */
export function watchSoon(db: OrgDb, now: number): void {
  const at = now + WATCH.after_change;
  if ((nextWatch(db) ?? Infinity) > at) db.run("UPDATE organization SET watch_at = ?", at);
}

/** list_alerts */
export function listAlerts(db: OrgDb, _call: OrgCall, { state, limit = LIST_LIMITS.default, after = "~" }: InputOf<"list_alerts">): ReplyOf<"list_alerts"> {
  const rows = db.all<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE ${state === undefined ? LIVE : "state IN (?)"} AND id < ? ORDER BY id DESC LIMIT ?`, ...(state === undefined ? [] : [state]), after, limit + 1);
  const { page, next } = pageOf(rows, limit, (r) => r.id);
  return { alerts: page.map(toAlert), next };
}

/** The alert a call names, if it still is one. */
function setState(db: OrgDb, call: OrgCall, id: string, state: "acked" | "muted", until: number | null): AlertView {
  const was = db.one<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE id = ?`, id);
  if (was === undefined) throw new ApiError("not_found", `no alert ${id}`);
  if (was.state === RESOLVED) throw new ApiError("conflict", `${id} is resolved: it is no longer so`, { reason: RESOLVED });
  if (was.state === state && was.muted_until === until) return toAlert(was);
  db.run("UPDATE alerts SET state = ?, muted_until = ? WHERE id = ?", state, until, id);
  db.event(call, `alert.${state}`, id, until === null ? {} : { until });
  return toAlert({ ...was, state, muted_until: until });
}

/** ack_alert */
export const ackAlert = (db: OrgDb, call: OrgCall, { alert }: InputOf<"ack_alert">): ReplyOf<"ack_alert"> => setState(db, call, alert, "acked", null);

/** mute_alert */
export const muteAlert = (db: OrgDb, call: OrgCall, { alert, until }: InputOf<"mute_alert">): ReplyOf<"mute_alert"> => setState(db, call, alert, "muted", Date.parse(until));
