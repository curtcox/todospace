// What nobody called for: the alarm's work, and what is kept. Drawing funds for each would cost more than
// it, so it is owed until there are some. A budget counts it, but does not stop it.
import { DAY_MS } from "@todospace/spec";
import type { OrgDb } from "../db.ts";
import { isSku, type Line, moreThan } from "./prices.ts";

/** How often what is kept is charged for, and what a month of it is. */
const RENT_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const MEGABYTE = 1_000_000;

const rentFrom = (db: OrgDb): number | null => db.one<{ at: number | null }>("SELECT rent_from AS at FROM organization")?.at ?? null;

function owe(db: OrgDb, lines: readonly Line[]): void {
  for (const [sku, units] of lines) if (units > 0) db.run("INSERT INTO owed (sku, units) VALUES (?, ?) ON CONFLICT DO UPDATE SET units = units + excluded.units", sku, units);
}

/** Whole units owed. */
export const owedNow = (db: OrgDb): Line[] => db.all<{ sku: string; units: number }>("SELECT sku, CAST(units AS INTEGER) AS units FROM owed WHERE units >= 1").flatMap(({ sku, units }) => (isSku(sku) ? [[sku, units] as const] : []));

/** Owe for what the alarm has just done, and what else that took, if it did anything and there is someone who pays. */
export function oweForAlarm(db: OrgDb, also: readonly Line[]): void {
  const { used } = db;
  if (used.written === 0 || rentFrom(db) === null) return;
  const lines: Line[] = [["read_call", 1], ...also];
  owe(db, [...lines, ...moreThan(lines, used)]);
}

/** Owe for making the page anyone may read. */
export function oweForPage(db: OrgDb): void {
  if (rentFrom(db) === null) return;
  const lines: Line[] = [["read_call", 1], ["forecast", 1]];
  owe(db, [...lines, ...moreThan(lines, db.used)]);
}

/** Whether the organization has a page anyone may read, which it pays for by the month. */
export const pageOn = (db: OrgDb): boolean => db.one<{ page_on: number }>("SELECT page_on FROM organization")?.page_on === 1;

/** Owe for a call to SubEtha, and for keeping what came of it. */
export function oweForMessage(db: OrgDb): void {
  if (rentFrom(db) === null) return;
  const lines: Line[] = [["message_call", 1]];
  owe(db, [...lines, ...moreThan(lines, db.used)]);
}

/** Owe for hashing events for an audit snapshot, or for publishing one, as for publishing anything. */
export function oweForSnapshot(db: OrgDb, published: boolean): void {
  if (rentFrom(db) === null) return;
  const lines: Line[] = [[published ? "write_call" : "read_call", 1]];
  owe(db, [...lines, ...moreThan(lines, db.used)]);
}

/** When what is kept is next to be charged for; null while nobody pays. */
export const nextRent = (db: OrgDb): number | null => {
  const from = rentFrom(db);
  return from === null ? null : from + RENT_MS;
};

/** Owe for what was kept since last time, by its size now. Answers whether it comes to a whole unit: drawing funds for less would cost more than it. */
export function oweRent(db: OrgDb, now: number): boolean {
  const from = rentFrom(db);
  if (from === null) return false;
  const months = (now - from) / MONTH_MS;
  const lines: Line[] = [["storage_month", Math.ceil(db.size / MEGABYTE) * months], ["public_org_month", pageOn(db) ? months : 0]];
  owe(db, lines);
  db.run("UPDATE organization SET rent_from = ?", now);
  return owedNow(db).some(([sku]) => lines.some(([rent]) => rent === sku));
}

/** Nobody pays any more: nothing is owed, nor will be until someone does. */
export function forgetRent(db: OrgDb): void {
  db.run("DELETE FROM owed");
  db.run("UPDATE organization SET rent_from = NULL");
}
