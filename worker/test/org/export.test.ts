// export_organization, on the organization's own tables: that every table and column is in it or is
// left out for a reason, and that its pages join into one whole however small they are.
// worker/test/export.test.ts has the rest, through the app.
import { describe, expect, it } from "vitest";
import { EXPORT_LISTS, type ExportPage } from "@todospace/spec";
import { OrgDb } from "../../src/org/db.ts";
import { exportLists } from "../../src/org/export.ts";
import { ORG_TABLES } from "../../src/org/schema.ts";
import { inOrg, newOrg, reply, run } from "./harness.ts";

/** What no export has, and why its owner loses nothing by it. */
const LEFT_OUT: Record<string, string | Record<string, string>> = {
  replies: "answers kept for a day, for retries",
  task_texts: "an index of titles, bodies and notes",
  task_search: "an index of titles, bodies and notes",
  task_tags: "an index of tags, which tasks have",
  worker_attempts: "counts of attempts, by what tasks need",
  open_counts: "counts of open tasks, for the detectors",
  sleepers: "workers asleep, for an hour at most",
  alert_messages: "messages on their way, forgotten in a day",
  funds: "money held for minutes, and then given back",
  owed: "parts of units not yet charged",
  ended_credentials: "kept for 30 days, for the detectors",
  hashed: "worked out from the events",
  organization: { created_at: "the directory says when it was made", watch_at: "when to look next", rent_from: "when to charge next", erase_at: "when to ask whether it is deleted", page_on: "the directory says whether it is public", page_at: "when to make its page next", page_made: "when its page was last made" },
  alert_topic: { one: "there is one", token_sealed: "a credential, which its owner has" },
  content_store: { one: "there is one", key_sealed: "a credential, which its owner has" },
  wake_topic: { one: "there is one", token_sealed: "a credential, which its owner has", ready: "for sleepers", act_at: "for sleepers", failures: "for sleepers" },
  tasks: { open_parts: "counted from tasks", fence: "for leases only", version: "for changes only", score_key: "worked out", rescore_at: "worked out", title_key: "from the title", steering: "from the title and body", outsider: "by_outsider says whether, and reported_by who" },
  edges: { kind: "there is one" },
  externals: { since: "for the detectors", reader: "for looking at another organization's task", look_at: "when to look next", cancelled: "found by looking" },
  leases: { fence: "for calls on the lease only" },
  attempts: { fence: "for leases only" },
};

const all = async (org: string, limit: number): Promise<{ whole: ExportPage; pages: number }> => {
  let after: string | undefined;
  let whole: ExportPage | undefined;
  for (let pages = 1; ; pages++) {
    const page = await reply(org, "ana", "export_organization", { limit, ...(after === undefined ? {} : { after }) });
    expect(EXPORT_LISTS.reduce((n, l) => n + page[l].length, 0)).toBeLessThanOrEqual(limit);
    if (whole === undefined) whole = page;
    else for (const l of EXPORT_LISTS) (whole[l] as unknown[]).push(...page[l]);
    if (page.next === null || page.next === '["member_changes"]') return { whole, pages };
    after = page.next;
  }
};

/** An organization with something in every list. */
async function busy(): Promise<string> {
  const org = newOrg();
  await reply(org, "ana", "create_queue", { queue: "docs" });
  await reply(org, "ana", "set_capability", { capability: "ts", implies: ["js"] });
  await reply(org, "ana", "block_reporter", { reporter: "cy/laptop", reason: "Spam" });
  await reply(org, "ana", "set_policy", { kind: "wip", per_worker: 2 });
  await reply(org, "ana", "set_policy", { kind: "detector", failing_after: 1 });
  await reply(org, "ana", "set_budget", { monthly_microdollars: 5_000_000 });
  await reply(org, "ana", "set_budget", { principal: "bot", monthly_microdollars: 1000 });
  const { created } = await reply(org, "ana", "report_needed", { tasks: [{ key: "a", title: "A", importance: 5, every: "1w" }, { title: "B", after: ["a"], after_external: [{ source: "example", id: "7" }] }, { title: "C" }] });
  await reply(org, "ana", "add_note", { task: created[1]!.id, text: "Careful" });
  const first = await reply(org, "bot", "ask_for_work", { status: { capabilities: ["ts"] } });
  if (first.outcome !== "task") throw new Error("no task");
  await reply(org, "bot", "report_done", { lease: first.lease.id, fence: first.lease.fence, outcome: "done", notes: "Fine", result: { text: "It fits" } });
  await reply(org, "bot", "ask_for_work", {});
  await reply(org, "ana", "pause_organization", { reason: "a while" });
  await reply(org, "ana", "system_run", {});
  for (const set of ["set_alert_topic", "set_wake_topic"] as const) await reply(org, "ana", set, { topic: "@ana/todospace", token: "sealed" });
  await reply(org, "ana", "set_content_store", { key: "sealed" });
  await inOrg(org, (db) => {
    db.run("INSERT INTO spending (month, member, sku, units, microdollars) VALUES ('2026-12', 'ana', 'read_call', 2, 8), ('2026-12', 'ana', 'gone', 1, 1), ('2026-12', 'bot', 'read_call', 1, 4)");
    db.run("INSERT INTO snapshots (seq, cid, at, kept_until) VALUES (1, 'x', 0, 1)");
    db.run("INSERT INTO alerts (id, detector, severity, dedup_key, state, first_seen, last_seen) VALUES ('alr_1', 'growth', 'info', 'k', 'resolved', 0, 0)");
  });
  return org;
}

describe("export_organization", () => {
  it("has something in every list, the same however small its pages", async () => {
    const org = await busy();
    const { whole, pages } = await all(org, 1000);
    expect(pages).toBe(1);
    for (const l of EXPORT_LISTS) expect(whole[l].length, l).toBeGreaterThan(0);
    expect(whole.paused).toMatchObject({ by: "ana", reason: "a while" });
    expect(whole.tasks.map((t) => [t.title, t.state])).toEqual([["A", "done"], ["B", "open"], ["C", "leased"], ["A", "open"]]);
    expect(whole.edges.map((e) => e.after)).toEqual([whole.tasks[0]!.id, whole.externals[0]!.id]);
    expect(whole.attempts[0]).toMatchObject({ task: whole.tasks[0]!.id, outcome: "done", notes: "Fine", result: { text: "It fits" } });
    expect(whole.content_store).toMatchObject({ keep_months: 12, set_by: "ana" });
    expect(whole.budgets).toEqual([{ principal: null, monthly_microdollars: 5_000_000 }, { principal: "bot", monthly_microdollars: 1000 }]);
    expect(whole.spending.length).toBe(3);
    expect(whole.events.map((e) => e.seq)).toEqual(whole.events.map((_, i) => i + 1));

    for (const limit of [1, 3]) {
      const small = (await all(org, limit)).whole;
      for (const l of EXPORT_LISTS) expect(small[l], `${l} by ${String(limit)}`).toEqual(whole[l]);
    }
  });

  it("ends a page early when its texts are long", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: Array.from({ length: 60 }, () => ({ title: "Long", body: "x".repeat(20_000) })) });
    const first = await reply(org, "ana", "export_organization", { limit: 1000 });
    expect(first.tasks.length).toBeGreaterThan(40);
    expect(first.tasks.length).toBeLessThan(60);
    expect((await all(org, 1000)).whole.tasks.length).toBe(60);
  });

  it("refuses a place that is not one of its own", async () => {
    const org = newOrg();
    for (const after of ["x", "{}", "[]", '["nothing"]', '["tasks","a"]', '["tasks",1,2]', '["tasks",null]', '["tasks",1.5]', '["queues",1]', '["spending","2026-12"]', '["member_changes","a"]', '["member_changes",1,2]']) {
      expect(await run(org, "ana", "export_organization", { after }), after).toMatchObject({ ok: false, error: { code: "conflict" } });
    }
  });

  it("leaves out no table or column without saying why", async () => {
    await inOrg(await busy(), (_db, call, state) => {
      const queries: string[] = [];
      const exec = (query: string, ...args: SqlStorageValue[]) => {
        queries.push(query);
        return state.storage.sql.exec(query, ...args);
      };
      exportLists(new OrgDb({ exec } as unknown as SqlStorage), call, { organization: call.org, limit: 1000 });
      const missing = ORG_TABLES.flatMap((table) => {
        const why = LEFT_OUT[table] ?? {};
        if (typeof why === "string") return [];
        const read = queries.filter((q) => new RegExp(`FROM ${table}\\b`).test(q)).join(" ");
        const columns = state.storage.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info(?)", table).toArray();
        return columns.filter(({ name }) => why[name] === undefined && !new RegExp(`\\b${name}\\b`).test(read)).map(({ name }) => `${table}.${name}`);
      });
      // The organization's id is the directory's to say.
      expect(missing).toEqual(["organization.id"]);
      expect(Object.keys(LEFT_OUT).filter((t) => !(ORG_TABLES as readonly string[]).includes(t))).toEqual([]);
    });
  });
});
