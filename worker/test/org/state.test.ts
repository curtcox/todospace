// The one writer of a task's state (worker/src/org/state.ts), through every pair of states.
import { describe, expect, it } from "vitest";
import { TASK_STATES, isSatisfied, type TaskState } from "@todospace/spec";
import { stateChange } from "../../src/analysis/states.ts";
import { insertTasks } from "../../src/org/adding.ts";
import type { OrgCall, OrgDb } from "../../src/org/db.ts";
import { changeState } from "../../src/org/state.ts";
import { inOrg, newOrg } from "./harness.ts";

/** The pairs that may follow each other, written out: a change to the table is a change here. */
const ALLOWED = [
  "open leased",
  "reported open", "reported cancelled", "open decomposed", "open cancelled",
  "leased open", "leased done", "leased decomposed", "leased cancelled",
  "decomposed done", "decomposed cancelled",
  "done open", "done decomposed",
  "cancelled open", "cancelled decomposed",
];
/** How a task comes to each state; no task is in the others. */
const PATHS: Partial<Record<TaskState, TaskState[]>> = { open: [], leased: ["leased"], decomposed: ["decomposed"], done: ["leased", "done"], cancelled: ["cancelled"] };

type Row = { state: TaskState; version: number; updated_at: number; unmet: number; open_parts: number };
const row = (db: OrgDb, id: string) => db.one<Row>("SELECT state, version, updated_at, unmet, open_parts FROM tasks WHERE id = ?", id)!;
const events = (db: OrgDb) => db.all<{ type: string; subject: string }>("SELECT type, subject FROM events ORDER BY seq");

describe("changing a task's state", () => {
  it("is allowed for the pairs the table declares, and no others", () => {
    const allowed = TASK_STATES.flatMap((from) => TASK_STATES.filter((to) => stateChange(from, to) !== null).map((to) => `${from} ${to}`));
    expect(allowed.sort()).toEqual([...ALLOWED].sort());
  });

  /** A part in a state, with the whole it is part of, a task it waits for, and one waiting for it. */
  function setUp(db: OrgDb, call: OrgCall, path: readonly TaskState[]) {
    const [whole = "", before = ""] = insertTasks(db, call, [{ title: "Whole" }, { title: "Before" }]);
    changeState(db, call, whole, "decomposed");
    const [id = "", waiter = ""] = insertTasks(db, call, [{ key: "t", title: "T", parent: whole, after: [before] }, { title: "Waits", after: ["t"] }]);
    insertTasks(db, call, [{ title: "Other part", parent: whole }]);
    for (const to of path) changeState(db, call, id, to);
    db.run("UPDATE tasks SET rescore_at = NULL");
    return { whole, before, id, waiter };
  }

  for (const from of TASK_STATES)
    for (const to of TASK_STATES) {
      const path = PATHS[from];
      if (path === undefined) continue;
      it(`from ${from} to ${to} ${ALLOWED.includes(`${from} ${to}`) ? "brings all that comes with it" : "is refused, and changes nothing"}`, async () => {
        await inOrg(newOrg(), (db, call) => {
          const { whole, before, id, waiter } = setUp(db, call, path);
          const was = { task: row(db, id), waiter: row(db, waiter), whole: row(db, whole), events: events(db).length };
          const later = { ...call, now: call.now + 5000 };
          const change = stateChange(from, to);
          if (change === null) {
            expect(() => changeState(db, later, id, to)).toThrow(`may not become ${to}`);
            expect({ task: row(db, id), waiter: row(db, waiter), whole: row(db, whole), events: events(db).length }).toEqual(was);
            return;
          }
          expect(changeState(db, later, id, to)).toEqual([id]);
          expect(row(db, id)).toMatchObject({ state: to, version: was.task.version + 1, updated_at: later.now });
          const by = Number(isSatisfied(from)) - Number(isSatisfied(to));
          expect(row(db, waiter)).toMatchObject({ unmet: was.waiter.unmet + by, version: was.waiter.version + Math.abs(by) });
          expect(row(db, whole).open_parts).toBe(was.whole.open_parts + by);
          expect(events(db).slice(was.events)).toEqual(change.event === null ? [] : [{ type: change.event, subject: id }]);
          const marked = db.one<{ rescore_at: number | null }>("SELECT rescore_at FROM tasks WHERE id = ?", before)?.rescore_at === 0;
          expect(marked).toBe(to === "cancelled" || isSatisfied(from));
        });
      });
    }
});
