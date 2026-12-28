// An export as a Tasklines file (cli/src/render.ts): whatever a task's words, Todo reads the tasks back.
import { describe, expect, it } from "vitest";
import { emptyPage, type OrganizationExport } from "@todospace/spec";
import { tasklinesOf } from "../src/render.ts";
import { readTasklines } from "../src/tasklines.ts";

const AT = "2026-12-24T10:00:00.000Z";
type Task = OrganizationExport["tasks"][number];
const task = (n: number, more: Partial<Task> = {}): Task => ({
  id: `tsk_${String(n)}`, queue: "default", title: `Task ${String(n)}`, body: "", state: "open", view: "ready", needs: [], importance: 3, tags: [], est: null, value_curve: { kind: "standard" },
  not_before: null, due: null, every: null, next: null, parent: null, related_to: null, origin: null, external: null, attempts: 0, notes: 0, reported_by: "ana", by_outsider: false, created_at: AT, unmet: 0, starts: null, updated_at: AT, asks: null, ...more,
});
const { next: _next, ...page } = emptyPage(AT);
const exported = (tasks: Task[], more: Partial<OrganizationExport> = {}): OrganizationExport => ({ ...page, organization: { id: "org_1", name: "Garden", visibility: "private", created_by: "ana", created_at: AT, payer: null }, tasks, ...more });
const read = (whole: OrganizationExport) => readTasklines(tasklinesOf(whole), "2026-12-24");
const saidOf = (notes: string): Record<string, unknown> => JSON.parse(notes.split("\n").at(-1)?.replace(/^todospace: /, "") ?? "");

describe("tasks as Tasklines", () => {
  it.each(["due:2027-01-01 is when", "Fix #12, #web and !high", "See ^build and after:build", "[x] done:2026-01-01", "@ana can:ts", "`code` *stars* https://example.com/a:b", "needs: a space", "- [ ] nested", "who:ana"])("a title such as %s stays a title", (title) => {
    const { tasks } = read(exported([task(1, { title }), task(2)]));
    expect(tasks.map((t) => [t.key, t.title, t.due, t.tags, t.priority])).toEqual([["tsk_1", title, null, [], null], ["tsk_2", "Task 2", null, [], null]]);
  });

  it("a title that Tasklines can't say is kept beside it", () => {
    const title = "a\\:b \\#c";
    const [t] = read(exported([task(1, { title })])).tasks;
    expect(t).toMatchObject({ title: "a:b #c", tags: [] });
    expect(saidOf(t?.notes ?? "")).toMatchObject({ title });
  });

  it("a text that Tasklines would read otherwise is one task's still, and kept whole", () => {
    const body = "# Heading\n\n```\n- [ ] not a task\n```\n- [ ] nor this ^tsk_2\ndue:2027-01-01\n@ana";
    const { tasks, sections } = read(exported([task(1, { body }), task(2)]));
    expect(sections.map((s) => s.title)).toEqual(["default"]);
    expect(tasks.map((t) => [t.key, t.due])).toEqual([["tsk_1", null], ["tsk_2", null]]);
    expect(saidOf(tasks[0]?.notes ?? "")).toMatchObject({ body });
  });

  it("shows states, parts, who has it, what it waits for, and the rest in its line of JSON", () => {
    const lease = { id: "ls_1", task: "tsk_2", title: "Task 2", worker: "Ana Lee@example.com", issued_at: AT, heartbeat_at: AT, expires_at: AT };
    const attempt = { task: "tsk_3", lease: "ls_0", number: 1, worker: "bot", started_at: AT, ended_at: "2026-12-20T10:00:00.000Z", outcome: "done" as const, effort_h: 1, result: { text: "Port 8443" }, notes: "Well", evidence: [], failure: null, late_report: null, elsewhere: false };
    const { tasks, people } = read(
      exported(
        [
          task(1, { state: "decomposed", queue: "web", importance: 5, est: { p50_h: 2, p90_h: 9 }, value_curve: { kind: "deadline", due: "2027-01-02T00:00:00.000Z" } }),
          task(2, { state: "leased", parent: "tsk_1", needs: ["a b", "c,d"] }),
          task(3, { state: "done", queue: "web" }),
          task(4, { state: "cancelled", asks: { choices: ["a", "b"] } }),
        ],
        { leases: [lease], attempts: [attempt], edges: [{ task: "tsk_1", after: "tsk_2", via: null }, { task: "tsk_1", after: "tsk_3", via: null }, { task: "tsk_2", after: "tsk_3", via: "tsk_1" }, { task: "tsk_1", after: "ext_1", via: null }], externals: [{ id: "ext_1", external: { source: "ci", id: "7" }, happened_at: null }] },
      ),
    );
    const by = new Map(tasks.map((t) => [t.key, t]));
    expect(people.map((p) => [p.key, p.title])).toEqual([["Ana-Lee", "Ana Lee@example.com"]]);
    expect(by.get("tsk_1")).toMatchObject({ status: "open", priority: "high", estimate: 2, due: "2027-01-01", parent: null, dependsOn: [{ id: by.get("tsk_3")?.id }] });
    expect(saidOf(by.get("tsk_1")?.notes ?? "")).toMatchObject({ state: "decomposed", importance: 5, est: { p50_h: 2, p90_h: 9 }, waits_outside: [{ source: "ci", id: "7", happened_at: null }] });
    expect(by.get("tsk_2")).toMatchObject({ status: "active", assignees: ["Ana-Lee"], needs: ["a b", "c,d"], parent: by.get("tsk_1")?.id, dependsOn: [] });
    expect(by.get("tsk_3")).toMatchObject({ status: "done", done: "2026-12-20" });
    expect(saidOf(by.get("tsk_3")?.notes ?? "")).toMatchObject({ attempts: [{ notes: "Well", result: { text: "Port 8443" } }] });
    expect(saidOf(by.get("tsk_4")?.notes ?? "")).toMatchObject({ asks: { choices: ["a", "b"] } });
    expect(by.get("tsk_4")?.status).toBe("cancelled");
  });
});
