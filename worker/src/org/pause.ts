// Pausing the organization (PLAN §9): while it is, asks for work are told so and given nothing new.
// Leases go on, and work is still reported, so nothing that was under way is lost.
import type { InputOf, PauseReply } from "@todospace/spec";
import { iso } from "../time.ts";
import type { OrgCall, OrgDb } from "./db.ts";

/** Since when, by whom and why the organization is paused; null when it is not. */
export function pausedNow(db: OrgDb): PauseReply["paused"] {
  const row = db.one<{ at: number; by: string; reason: string | null }>("SELECT paused_at AS at, paused_by AS by, paused_reason AS reason FROM organization WHERE paused_at IS NOT NULL");
  return row === undefined ? null : { ...row, at: iso(row.at) };
}

/** pause_organization. Paused already, it is from now on for the reason given last. */
export function pauseOrganization(db: OrgDb, call: OrgCall, { reason }: InputOf<"pause_organization">): PauseReply {
  db.run("UPDATE organization SET paused_at = ?, paused_by = ?, paused_reason = ? WHERE id = ?", call.now, call.actor, reason ?? null, call.org);
  db.event(call, "organization.paused", null, reason === undefined ? {} : { reason });
  return { paused: pausedNow(db) };
}

/** resume_organization. Nothing changes if it was not paused. */
export function resumeOrganization(db: OrgDb, call: OrgCall): PauseReply {
  if (pausedNow(db) === null) return { paused: null };
  db.run("UPDATE organization SET paused_at = NULL, paused_by = NULL, paused_reason = NULL WHERE id = ?", call.org);
  db.event(call, "organization.resumed", null);
  return { paused: null };
}
