// Finding tasks (PLAN §5.1): search_tasks, list_tasks by tag, reporter and due time, and noticing
// a repeated title. Their queries are checked in query-plans.test.ts.
import { describe, expect, it } from "vitest";
import { type ReplyOf } from "@todospace/spec";
import { OrgDb } from "../../src/org/db.ts";
import { ORG_MIGRATIONS } from "../../src/org/schema.ts";
import { inOrg, newOrg, reply, run, type Body } from "./harness.ts";

const titles = (r: { tasks: readonly { title: string }[] }) => r.tasks.map((t) => t.title);
const at = (day: number) => new Date(Date.UTC(2027, 0, day)).toISOString();

describe("search_tasks", () => {
  it("finds words in titles, bodies and notes, titles first, each task once", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", {
      tasks: [
        { title: "Write docs", body: "How to rotate the login key" },
        { title: "Login page", queue: "web", body: "The login form of the login page" },
        { title: "Deploy", importance: 5 },
      ],
    });
    const find = async (text: string, more: Omit<Body<"search_tasks">, "text"> = {}) => titles(await reply(org, "mia", "search_tasks", { text, ...more }));
    expect(await find("login")).toEqual(["Login page", "Write docs"]);
    expect(await find("LOG")).toEqual(["Login page", "Write docs"]);
    expect(await find("key rotate")).toEqual(["Write docs"]);
    expect(await find("login", { queue: "web" })).toEqual(["Login page"]);
    expect(await find("login", { limit: 1 })).toEqual(["Login page"]);
    expect(await find("login deploy")).toEqual([]);
    expect(await find("title:login OR *")).toEqual([]);
    expect(await find('"')).toEqual([]);

    expect(await find("certificate")).toEqual([]);
    for (const notes of ["Expired certificate", "certificate renewed"]) {
      const got = await reply(org, "bot", "ask_for_work", {});
      if (got.outcome !== "task") throw new Error("expected a task");
      expect(got.task.title).toBe("Deploy");
      await reply(org, "bot", "release", { lease: got.lease.id, fence: got.lease.fence, reason: notes });
    }
    expect(await find("certificate")).toEqual(["Deploy"]);
    expect(await find("certificate", { state: "done" })).toEqual([]);
  });

  it("finds text however its characters were written", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "Paint 20 m²" }, { title: "Ｆｕｌｌ width" }, { title: "한글".normalize("NFD") }, { title: "Café" }] });
    for (const text of ["m²", "m2", "full", "한글", "cafe", "Café".normalize("NFD")]) expect((await reply(org, "mia", "search_tasks", { text })).tasks, text).toHaveLength(1);
  });

  it("is not changed by a dry run", async () => {
    const org = newOrg();
    expect((await run(org, "ana", "report_needed", { tasks: [{ title: "Ghost" }] }, { dryRun: true })).ok).toBe(true);
    expect(await reply(org, "ana", "search_tasks", { text: "ghost" })).toEqual({ tasks: [] });
  });
});

describe("list_tasks", () => {
  /** Every page of one task each, in order. */
  async function paged(org: string, filter: Body<"list_tasks">): Promise<string[]> {
    const all: string[] = [];
    let page: ReplyOf<"list_tasks"> = await reply(org, "mia", "list_tasks", { ...filter, limit: 1 });
    for (;;) {
      all.push(...titles(page));
      if (page.next === null) return all;
      page = await reply(org, "mia", "list_tasks", { ...filter, limit: 1, after: page.next });
    }
  }

  it("filters by tag and reporter, newest first, and by due time, soonest first", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", {
      tasks: [
        { title: "A", tags: ["#bug", "#bug"], value_curve: { kind: "deadline", due: at(9) } },
        { title: "B", tags: ["#bug", "ui"], value_curve: { kind: "window", from: at(1), until: at(5) } },
        { title: "C", tags: ["#bugs"], value_curve: { kind: "deadline", due: at(5) } },
        { title: "D", value_curve: { kind: "decay", start_by: at(2) } },
      ],
    });
    await reply(org, "bo", "report_needed", { tasks: [{ title: "E", tags: ["#bug"], value_curve: { kind: "deadline", due: at(7) } }] });
    const cases: [Body<"list_tasks">, string[]][] = [
      [{ tag: "#bug" }, ["E", "B", "A"]],
      [{ reported_by: "ana" }, ["D", "C", "B", "A"]],
      [{ tag: "#bug", reported_by: "ana" }, ["B", "A"]],
      [{ due_before: at(9) }, ["B", "C", "E"]],
      [{ due_before: at(30) }, ["B", "C", "E", "A"]],
      [{ due_before: at(30), tag: "#bug" }, ["B", "E", "A"]],
      [{ due_before: at(30), reported_by: "ana", state: "open" }, ["B", "C", "A"]],
      [{ tag: "#bug", state: "done" }, []],
    ];
    for (const [filter, want] of cases) {
      expect(titles(await reply(org, "mia", "list_tasks", filter)), JSON.stringify(filter)).toEqual(want);
      expect(await paged(org, filter), JSON.stringify(filter)).toEqual(want);
    }
    // A page goes on from where the last one ended, though its last task is due at another time now, or none.
    const first = await reply(org, "mia", "list_tasks", { due_before: at(30), limit: 2 });
    expect(titles(first)).toEqual(["B", "C"]);
    await reply(org, "ana", "edit_task", { task: first.tasks[1]!.id, value_curve: { kind: "standard" } });
    expect(titles(await reply(org, "mia", "list_tasks", { due_before: at(30), after: first.next! }))).toEqual(["E", "A"]);
    await reply(org, "ana", "edit_task", { task: first.tasks[1]!.id, value_curve: { kind: "deadline", due: at(5) } });
    expect(await run(org, "mia", "list_tasks", { after: first.next! })).toMatchObject({ ok: false, error: { code: "conflict", detail_json: JSON.stringify({ reason: "other_list" }) } });
    expect((await reply(org, "mia", "list_tasks", { due_before: at(6) })).tasks.map((t) => t.due)).toEqual([at(5), at(5)]);
  });
});

describe("report_needed", () => {
  it("names an unfinished task whose title has the same words, and refuses nothing", async () => {
    const org = newOrg();
    const report = async (...names: string[]) => (await reply(org, "ana", "report_needed", { tasks: names.map((title) => ({ title })) })).created;
    const [first, other] = await report("Fix the login", "Fix the logout");
    expect([first!.possible_duplicate_of, other!.possible_duplicate_of]).toEqual([null, null]);
    const [again, new1, new2] = await report("the LOGIN: fix!", "New", "new");
    expect(again!.possible_duplicate_of).toBe(first!.id);
    expect(new1!.possible_duplicate_of).toBeNull();
    expect(new2!.possible_duplicate_of).toBe(new1!.id);

    // Done work may need doing again: only the unfinished one counts.
    const got = await reply(org, "bot", "ask_for_work", {});
    if (got.outcome !== "task") throw new Error("expected a task");
    expect(got.task.id).toBe(first!.id);
    await reply(org, "bot", "report_done", { lease: got.lease.id, fence: got.lease.fence, outcome: "done" });
    expect((await report("Fix the login"))[0]!.possible_duplicate_of).toBe(again!.id);
  });
});

describe("the migration that adds the search", () => {
  it("indexes the tasks and notes there were", async () => {
    const org = newOrg();
    await inOrg(org, (_db, call, state) => {
      const { sql } = state.storage;
      // Back to before that migration: its tables and columns gone, with tasks and notes kept.
      for (const table of ["task_search", "task_texts", "task_tags"]) sql.exec(`DROP TABLE ${table}`);
      for (const index of ["tasks_due", "tasks_state_due", "tasks_reporter", "tasks_title"]) sql.exec(`DROP INDEX ${index}`);
      for (const column of ["due", "title_key"]) sql.exec(`ALTER TABLE tasks DROP COLUMN ${column}`);
      const old = (id: string, title: string, curve: object, tags: string[]) =>
        sql.exec("INSERT INTO tasks (id, queue, title, body, state, value_curve_json, tags_json, reported_by, created_at, updated_at) VALUES (?, 'default', ?, 'words of the body', 'open', ?, ?, 'ana', ?, ?)", id, title, JSON.stringify(curve), JSON.stringify(tags), call.now, call.now);
      old("tsk_1", "Old one", { kind: "deadline", due: "2027-01-05T02:00:00.250+02:00" }, ["x"]);
      old("tsk_2", "Old two", { kind: "standard" }, []);
      sql.exec("INSERT INTO attempts (lease_id, task_id, worker, number, fence, started_at, notes) VALUES ('l1', 'tsk_2', 'bot', 1, 1, 0, NULL), ('l2', 'tsk_2', 'bot', 2, 2, 0, 'certificate')");
      sql.exec(ORG_MIGRATIONS.find((m) => m.includes("task_search"))!);
      const db = new OrgDb(sql);
      expect(db.all("SELECT id, due FROM tasks ORDER BY id")).toEqual([{ id: "tsk_1", due: Date.UTC(2027, 0, 5, 0, 0, 0, 250) }, { id: "tsk_2", due: null }]);
      const find = (word: string) => db.all<{ task_id: string }>("SELECT x.task_id FROM task_search s JOIN task_texts x ON x.id = s.rowid WHERE s.task_search MATCH ? ORDER BY x.id", word).map((r) => r.task_id);
      expect([find("one"), find("body"), find("certificate")]).toEqual([["tsk_1"], ["tsk_1", "tsk_2"], ["tsk_2"]]);
      expect(db.all("SELECT tag, task_id FROM task_tags")).toEqual([{ tag: "x", task_id: "tsk_1" }]);
    });
  });
});
