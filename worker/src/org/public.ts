// The page anyone may read of a public organization (PLAN §2.5). It is made here from the tables, at most
// so often and only after a change, and kept in the directory (worker/src/directory/public.ts), where
// visitors read it. What is on it is named field by field: nothing of who does the work, or how it goes.
import { DAY_MS, MINUTE_MS, PUBLIC_PAGE_HOLDS as HOLDS, type PublicPage, type PublicTask, type TaskState } from "@todospace/spec";
import { openView } from "../analysis/readiness.ts";
import { iso } from "../time.ts";
import type { OrgDb } from "./db.ts";
import { forecastAll } from "./forecast.ts";
import { oweRent, pageOn } from "./money/owing.ts";
import { openToOutsiders } from "./queues.ts";
import { flowIs, stateIs } from "./sets.ts";

const EVERY_MS = 15 * MINUTE_MS;
/** One change often comes with others. */
const SOON_MS = MINUTE_MS;
const LATELY_MS = HOLDS.days * DAY_MS;
/** The texts on it take no more than this together: a row in D1 holds two megabytes. */
const BODY_BYTES = 500_000;

/** When the page is next to be made; null while there is no need. */
export const nextPage = (db: OrgDb): number | null => db.one<{ page_at: number | null }>("SELECT page_at FROM organization")?.page_at ?? null;

/** Have it made then. */
export const pageAt = (db: OrgDb, at: number | null): void => {
  db.run("UPDATE organization SET page_at = ?", at);
};

/** Anyone may see the organization from now on, and the page is to be made at that time; or, with null, only its members. */
export function show(db: OrgDb, at: number | null, now: number): void {
  if (pageOn(db) !== (at !== null)) {
    // What was kept until now is charged for as it was.
    oweRent(db, now);
    db.run("UPDATE organization SET page_on = ?", Number(at !== null));
  }
  pageAt(db, at);
}

/** Something changed: make the page again before long. A change that comes when that is set already writes nothing. */
export function pageSoon(db: OrgDb, now: number): void {
  if (!pageOn(db) || nextPage(db) !== null) return;
  const made = db.one<{ page_made: number | null }>("SELECT page_made FROM organization")?.page_made ?? 0;
  pageAt(db, Math.max(now + SOON_MS, made + EVERY_MS));
}

type Row = { id: string; queue: string; title: string; body: string; state: TaskState; unmet: number; not_before: number | null };
const COLUMNS = "t.id, t.queue, t.title, t.body, t.state, t.unmet, t.not_before";

/** Make the page, as of now. */
export function makePage(db: OrgDb, now: number): PublicPage {
  const encoder = new TextEncoder();
  let room: number = BODY_BYTES;
  const shown = (r: Row, state: PublicTask["state"], doneAt: number | null): PublicTask => {
    const bytes = encoder.encode(JSON.stringify(r.body)).length;
    const cut = bytes > room;
    if (!cut) room -= bytes;
    return {
      id: r.id,
      queue: r.queue,
      title: r.title,
      body: cut ? "" : r.body,
      cut,
      state,
      view: state === "open" ? openView(r.unmet, r.not_before, now) : null,
      // One that is only reported is not told of by its id either.
      after: db.all<{ id: string }>(`SELECT p.id FROM edges e CROSS JOIN tasks p ON p.id = e.after_id WHERE e.task_id = ? AND e.via IS NULL AND NOT ${stateIs("reported", "p")} LIMIT ${String(HOLDS.after)}`, r.id).map((p) => p.id),
      done_at: doneAt === null ? null : iso(doneAt),
    };
  };
  const latest = (state: "open" | "leased" | "decomposed") => db.all<Row>(`SELECT ${COLUMNS} FROM tasks t WHERE ${stateIs(state, "t")} ORDER BY t.id DESC LIMIT ${String(HOLDS.unfinished)}`).map((row) => ({ row, state }));
  const unfinished = [...latest("open"), ...latest("leased"), ...latest("decomposed")].sort((a, b) => (a.row.id < b.row.id ? 1 : -1)).slice(0, HOLDS.unfinished);
  const finishing = `FROM events e INDEXED BY events_flow CROSS JOIN tasks t ON t.id = e.subject WHERE ${flowIs("task.done", "e")} AND e.at >= ? AND ${stateIs("done", "t")}`;
  // One reopened and done again was done twice: the last time counts.
  const done = db.all<Row & { at: number }>(`SELECT ${COLUMNS}, e.at ${finishing} ORDER BY e.at DESC LIMIT ${String(2 * HOLDS.finished)}`, now - LATELY_MS);
  const finished = done.filter((r, i) => done.findIndex((d) => d.id === r.id) === i).slice(0, HOLDS.finished);
  const count = (from: string, ...args: number[]) => db.one<{ n: number }>(`SELECT ${from}`, ...args)?.n ?? 0;
  const inState = (state: TaskState) => count(`COUNT(*) AS n FROM tasks WHERE ${stateIs(state)}`);
  db.run("UPDATE organization SET page_at = NULL, page_made = ?", now);
  return {
    made_at: iso(now),
    totals: { open: inState("open"), leased: inState("leased"), decomposed: inState("decomposed"), done_lately: count(`COUNT(DISTINCT t.id) AS n ${finishing}`, now - LATELY_MS) },
    done_by: forecastAll(db, now),
    unfinished: unfinished.map(({ row, state }) => shown(row, state, null)),
    finished: finished.map((r) => shown(r, "done", r.at)),
    takes_reports: openToOutsiders(db),
  };
}
