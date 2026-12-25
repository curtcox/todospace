// Watching the organization for what is wrong (PLAN §5.9, §5.10): the object's alarm counts what the
// detectors (worker/src/analysis/detect.ts) look at, and keeps an alert for each thing they find,
// open until someone has seen it or it is no longer so.
import { ALERT_SEVERITIES, DAY_MS, HOUR_MS, LIST_LIMITS, MINUTE_MS, SYSTEM_ACTOR, type AlertSeverity, type AlertState, type AlertView, type Detector, type Finding, type InputOf, type ReplyOf } from "@todospace/spec";
import { NO_LIMITS } from "../analysis/capabilities.ts";
import { ApiError } from "../errors.ts";
import { newId } from "../ids.ts";
import { pageOf } from "../page.ts";
import { iso, isoOrNull } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { countAt, countOpen, findings, forgetRevoked } from "./facts.ts";
import { detectorPolicy } from "./policies.ts";
import { answered, tell } from "./telling.ts";

/** How soon after a change to look, and how often without one, since time passing can be what is wrong. */
const WATCH = { after_change: 10 * MINUTE_MS, otherwise: HOUR_MS } as const;
/** How long counts of open tasks and revoked credentials are kept: as long as a policy may look back. */
const KEPT = 30 * DAY_MS;
export type AlertRow = { id: string; detector: Detector; severity: AlertSeverity; subject: string | null; dedup_key: string; state: AlertState; first_seen: number; last_seen: number; count: number; explanation: string; muted_until: number | null };
export const ALERT_COLUMNS = "id, detector, severity, subject, dedup_key, state, first_seen, last_seen, count, explanation, muted_until";
export const toAlert = (r: AlertRow): AlertView => ({ id: r.id, detector: r.detector, severity: r.severity, subject: r.subject, explanation: r.explanation, state: r.state, first_seen: iso(r.first_seen), last_seen: iso(r.last_seen), times: r.count, muted_until: isoOrNull(r.muted_until) });
const RESOLVED = "resolved" satisfies AlertState;
const MUTED = "muted" satisfies AlertState;
const LIVE = `state <> '${RESOLVED}'`;

/** Something found: a new alert, or the one there is, open again if it had resolved or its mute is over. */
function raise(db: OrgDb, call: OrgCall, f: Finding): string {
  const key = JSON.stringify([f.detector, f.subject]);
  const was = db.one<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE dedup_key = ?`, key);
  if (was === undefined) {
    const id = newId("alert", call.now);
    db.run("INSERT INTO alerts (id, detector, severity, subject, dedup_key, state, first_seen, last_seen, explanation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, f.detector, f.severity, f.subject, key, "open" satisfies AlertState, call.now, call.now, f.explanation);
    db.event(call, "alert.opened", id, { detector: f.detector, subject: f.subject });
    tellOf(db, call, id);
    return id;
  }
  const back = was.state === RESOLVED;
  const opens = back || (was.state === "muted" && (was.muted_until ?? 0) <= call.now);
  db.run("UPDATE alerts SET explanation = ?, severity = ?, last_seen = ? WHERE id = ?", f.explanation, f.severity, call.now, was.id);
  if (opens) {
    db.run("UPDATE alerts SET state = ?, muted_until = NULL, first_seen = ?, count = ? WHERE id = ?", "open" satisfies AlertState, back ? call.now : was.first_seen, was.count + (back ? 1 : 0), was.id);
    db.event(call, "alert.opened", was.id, { detector: f.detector, subject: f.subject });
  }
  if (opens || (was.state === "open" && ALERT_SEVERITIES.indexOf(f.severity) > ALERT_SEVERITIES.indexOf(was.severity))) tellOf(db, call, was.id);
  return was.id;
}

/** Have people told of an alert, as it is now. */
function tellOf(db: OrgDb, call: OrgCall, id: string): void {
  const row = find(db, id);
  if (row !== undefined) tell(db, call, toAlert(row));
}

const find = (db: OrgDb, id: string): AlertRow | undefined => db.one<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE id = ?`, id);

/** Look for what is wrong, and set when to look again. Answers whether it took a forecast. */
function watch(db: OrgDb, call: OrgCall): boolean {
  const { found, foretold } = findings(db, call);
  const open = countOpen(db);
  db.run("INSERT OR REPLACE INTO open_counts (at, n) VALUES (?, ?)", call.now, open);
  // The last count before the time growth is measured from is kept, however old.
  const from = countAt(db, call.now - detectorPolicy(db).growth_h * HOUR_MS)?.at ?? 0;
  db.run("DELETE FROM open_counts WHERE at < ?", Math.min(from, call.now - KEPT));
  forgetRevoked(db, call.now - KEPT);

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
    answered(db, a.id, call.now);
  }
  db.run("UPDATE organization SET watch_at = ?", open + live === 0 ? null : call.now + WATCH.otherwise);
  return foretold;
}

/** When to look next; null with nothing to look for until something changes. */
export const nextWatch = (db: OrgDb): number | null => db.one<{ watch_at: number | null }>("SELECT watch_at FROM organization")?.watch_at ?? null;

/** Look, if it is time to. Answers whether it took a forecast. */
export function watchIfDue(db: OrgDb, call: OrgCall): boolean {
  const at = nextWatch(db);
  return at !== null && at <= call.now && watch(db, call);
}

/** Something changed: look soon. A change that comes when that is set already writes nothing. */
export function watchSoon(db: OrgDb, now: number): void {
  const at = now + WATCH.after_change;
  if ((nextWatch(db) ?? Infinity) > at) db.run("UPDATE organization SET watch_at = ?", at);
}

/** What is wrong now and not muted, the newest first. */
export const alertsNow = (db: OrgDb, most: number): AlertView[] =>
  db.all<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE ${LIVE} AND state <> '${MUTED}' ORDER BY id DESC LIMIT ?`, most).map(toAlert);

/** list_alerts */
export function listAlerts(db: OrgDb, _call: OrgCall, { state, limit = LIST_LIMITS.default, after = "~" }: InputOf<"list_alerts">): ReplyOf<"list_alerts"> {
  const rows = db.all<AlertRow>(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE ${state === undefined ? LIVE : "state IN (?)"} AND id < ? ORDER BY id DESC LIMIT ?`, ...(state === undefined ? [] : [state]), after, limit + 1);
  const { page, next } = pageOf(rows, limit, (r) => r.id);
  return { alerts: page.map(toAlert), next };
}

/** The alert a call names, if it still is one. */
function setState(db: OrgDb, call: OrgCall, id: string, state: "acked" | "muted", until: number | null, data: Record<string, unknown> = {}): AlertView {
  const was = find(db, id);
  if (was === undefined) throw new ApiError("not_found", `no alert ${id}`);
  if (was.state === RESOLVED) throw new ApiError("conflict", `${id} is resolved: it is no longer so`, { reason: RESOLVED });
  if (was.state === state && was.muted_until === until) return toAlert(was);
  db.run("UPDATE alerts SET state = ?, muted_until = ? WHERE id = ?", state, until, id);
  db.event(call, `alert.${state}`, id, until === null ? data : { until });
  answered(db, id, call.now);
  return toAlert({ ...was, state, muted_until: until });
}

/** ack_alert */
export const ackAlert = (db: OrgDb, call: OrgCall, { alert }: InputOf<"ack_alert">): ReplyOf<"ack_alert"> => setState(db, call, alert, "acked", null);

/** mute_alert */
export const muteAlert = (db: OrgDb, call: OrgCall, { alert, until }: InputOf<"mute_alert">): ReplyOf<"mute_alert"> => setState(db, call, alert, "muted", Date.parse(until));

/** Someone acknowledged an alert's message, by text or a call, say. Who is not told. An alert no longer open stays as it is. */
export function ackedOutside(db: OrgDb, id: string, via: string, now: number): void {
  if (find(db, id)?.state === "open") setState(db, { org: "", actor: SYSTEM_ACTOR, credential: null, ...NO_LIMITS, now }, id, "acked", null, { via });
}
