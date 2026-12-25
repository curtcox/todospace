// The stored order of ready tasks: what an ask reads is what working out every score afresh gives.
import { describe, expect, it } from "vitest";
import type { InputOf, NewTaskInput } from "@todospace/spec";
import { OrgDb } from "../../src/org/db.ts";
import { readyTasks, scoreNow } from "../../src/org/order.ts";
import { addRepeats } from "../../src/org/repeat.ts";
import { searchTasks } from "../../src/org/search.ts";
import { askForWork } from "../../src/org/work.ts";
import { inOrg, newOrg, reply, run } from "./harness.ts";

const DAY_MS = 24 * 3_600_000;
const iso = (at: number) => new Date(at).toISOString();
const report = async (org: string, tasks: NewTaskInput[]) => (await reply(org, "ana", "report_needed", { tasks })).created.map((c) => c.id);

/** Each group's tasks as an ask would read them, and by their scores worked out now. */
const orders = (db: OrgDb, now: number) => {
  const ready = readyTasks(db, now);
  return ready.groups().map((group) => {
    const stored = [...ready.bestFirst(group)];
    const fresh = stored.map((c) => ({ ...c, score_key: scoreNow(db, c.id, now).key })).sort((a, b) => b.score_key - a.score_key || a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
    return { ...group, stored, fresh };
  });
};

describe("the stored order", () => {
  it("is that of the scores, as deadlines near, work comes to wait, and time passes", async () => {
    const org = newOrg();
    const now = Date.now();
    const ids = await report(
      org,
      Array.from({ length: 40 }, (_, i): NewTaskInput => ({
        title: `T${String(i)}`,
        importance: 1 + (i % 5),
        needs: i % 3 === 0 ? ["ts"] : i % 7 === 0 ? ["gpu", "ts"] : [],
        ...(i % 4 === 0 ? { est: { p50: 1 + (i % 9) } } : {}),
        ...(i % 5 === 1 ? { value_curve: { kind: "deadline" as const, due: iso(now + i * DAY_MS) } } : {}),
        ...(i % 11 === 2 ? { value_curve: { kind: "window" as const, from: iso(now + i * DAY_MS), until: iso(now + 2 * i * DAY_MS) } } : {}),
      })),
    );
    const check = (at: number) =>
      inOrg(org, (db) => {
        const all = orders(db, at);
        expect(all.map((o) => o.needs)).toEqual(["", "gpu,ts", "ts"]);
        for (const { stored, fresh } of all) expect(stored, iso(at)).toEqual(fresh);
      });
    await check(now);
    await report(org, [{ key: "x", title: "X", after: [ids[1]!, ids[3]!] }, { key: "y", title: "Y", after: ["x"] }, { title: "Z", after: ["y", ids[7]!] }]);
    for (let day = 0; day <= 80; day += 4) await check(now + day * DAY_MS);
  });

  it("counts what waits through others, and for the whole a part belongs to", async () => {
    const org = newOrg();
    const [whole = ""] = await report(org, [{ title: "Whole" }]);
    const asked = await reply(org, "bot", "ask_for_work", {});
    if (asked.outcome !== "task") throw new Error("no task");
    await report(org, [{ key: "b", title: "B", after: [whole] }, { title: "C", after: ["b"] }]);
    await reply(org, "bot", "report_done", { lease: asked.lease.id, fence: asked.lease.fence, outcome: "decomposed", parts: [{ title: "First" }, { title: "Second" }] });
    const next = await reply(org, "bot", "ask_for_work", {});
    expect(next).toMatchObject({ task: { title: "First", why: "first of the ready tasks you can do: importance 3, 2 waiting for it, no estimate, and you worked on the task it is a part of" } });
  });

  /** An ask's answer, and the rows it read, with that many tasks ready and all of them scored. */
  const costs = async (ready: number, body: Omit<InputOf<"ask_for_work">, "organization">) => {
    const org = newOrg();
    const work = Array.from({ length: ready }, (_, i): NewTaskInput => ({ title: "T", queue: i % 4 < 2 ? "big" : "vast", needs: i % 2 ? ["ts"] : [] }));
    for (let i = 0; i < ready; i += 100) await report(org, work.slice(i, i + 100));
    return inOrg(org, (_db, call, state) => {
      const cursors: { rowsRead: number }[] = [];
      const counting = new OrgDb({
        exec: (query: string, ...args: SqlStorageValue[]) => {
          const cursor = state.storage.sql.exec(query, ...args);
          cursors.push(cursor);
          return cursor;
        },
      } as unknown as SqlStorage);
      const ask = (actor: string) => {
        cursors.length = 0;
        const answer = askForWork(counting, { ...call, actor }, { organization: org, ...body });
        return { outcome: answer.outcome, rows: cursors.reduce((n, c) => n + c.rowsRead, 0) };
      };
      return { first: ask("a"), next: ask("b") };
    });
  };

  it("costs an ask no more rows however many tasks are ready", async () => {
    const [few, many] = await Promise.all([costs(100, { status: { capabilities: ["ts"] } }), costs(1000, { status: { capabilities: ["ts"] } })]);
    expect(many.next.outcome).toBe("task");
    expect(many.next.rows).toBeLessThanOrEqual(few.next.rows + 5);
    expect(many.next.rows).toBeLessThan(60);
    // The first ask scores each new task, once.
    expect(many.first.rows).toBeLessThan(1000 * 10);
  });

  it("costs a worker no more queries for having done work, nor a change more rows for what is done", async () => {
    const org = newOrg();
    await report(org, Array.from({ length: 100 }, () => ({ title: "T" })));
    const uses = async (actor: string) => {
      const asked = await reply(org, actor, "ask_for_work", {});
      if (asked.outcome !== "task") throw new Error("no task");
      const done = { lease: asked.lease.id, fence: asked.lease.fence, outcome: "done" } as const;
      await reply(org, actor, "report_done", done);
      return inOrg(org, (_db, call, state) => {
        const cursors: { rowsRead: number }[] = [];
        const exec = (query: string, ...args: SqlStorageValue[]) => {
          const cursor = state.storage.sql.exec(query, ...args);
          cursors.push(cursor);
          return cursor;
        };
        const counting = new OrgDb({ exec } as unknown as SqlStorage);
        readyTasks(counting, call.now);
        cursors.length = 0;
        // What it did last makes every task it is offered be looked at for one that suits it better.
        askForWork(counting, { ...call, actor }, { organization: org });
        const queries = cursors.length;
        cursors.length = 0;
        addRepeats(counting, call);
        return { queries, rows: cursors.reduce((n, c) => n + c.rowsRead, 0) };
      });
    };
    for (let i = 0; i < 20; i++) {
      const { queries, rows } = await uses(`w${String(i)}`);
      expect(queries).toBeLessThan(45);
      expect(rows).toBeLessThan(5);
    }
  });

  it("costs an ask nothing for the tasks in queues it does not ask for", async () => {
    const [few, many] = await Promise.all([costs(100, { queues: ["small"], status: { capabilities: ["ts"] } }), costs(1000, { queues: ["small"], status: { capabilities: ["ts"] } })]);
    expect(many.next.outcome).toBe("try_again_later");
    expect(many.next.rows).toBeLessThanOrEqual(few.next.rows + 5);
    expect(many.next.rows).toBeLessThan(60);
  });

  it("leaves no query half read, which would slow every call after it", async () => {
    const org = newOrg();
    await report(org, Array.from({ length: 60 }, (_, i) => ({ title: `Same ${String(i)}`, queue: `q${String(i % 3)}` })));
    await inOrg(org, (_db, call, state) => {
      const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
      const exec = (query: string, ...args: SqlStorageValue[]) => {
        const cursor = state.storage.sql.exec(query, ...args);
        cursors.push(cursor);
        return cursor;
      };
      const db = new OrgDb({ exec } as unknown as SqlStorage);
      expect(askForWork(db, call, { organization: org }).outcome).toBe("task");
      expect(searchTasks(db, call, { organization: org, text: "same", limit: 5 }).tasks.length).toBe(5);
      expect(cursors.filter((c) => c.next().done !== true).length).toBe(0);
    });
  });

  it("is what ask_for_work follows", async () => {
    const org = newOrg();
    await report(org, [{ title: "Big", est: { p50: 8 } }, { title: "Small", est: { p50: 1 } }, { title: "Due", est: { p50: 8 }, value_curve: { kind: "deadline", due: iso(Date.now() + DAY_MS) } }, { title: "Now", est: { p50: 8 }, value_curve: { kind: "expedite" } }]);
    const got = [];
    for (let i = 0; i < 4; i++) got.push(await run(org, `bot${String(i)}`, "ask_for_work", {}));
    expect(got.map((r) => (r.ok ? (JSON.parse(r.json) as { task: { title: string } }).task.title : r.error.code))).toEqual(["Now", "Small", "Due", "Big"]);
  });
});
