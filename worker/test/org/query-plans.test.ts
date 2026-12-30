// Every query the organization's operations run, checked with EXPLAIN QUERY PLAN (PLAN §5.1): none
// may scan a whole table, unless it is listed below with why it must read every row, nor sort all
// its matches to return a page. A workload
// that calls each operation, with each filter, records the queries; a new query that scans fails
// here, so an index is added with the query that needs it.
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { FLOW_DAYS, OPEN_VIEWS, TASK_STATES, type OrgOperationName } from "@todospace/spec";
import { OrgDb, type OrgCall } from "../../src/org/db.ts";
import { makePage, nextPage, pageSoon, show } from "../../src/org/public.ts";
import { eraseAt } from "../../src/org/erase.ts";
import { watchSoon } from "../../src/org/alerts.ts";
import { answer, ensureOrganization, nextAlarm, onAlarm } from "../../src/org/ops.ts";
import { chargeFor, refund } from "../../src/org/money/charging.ts";
import { FundsShort, covers, dueAtOnce, expectFunds, fundsSettled, fundsToSettle, nextSettling, openFunds, settleLater } from "../../src/org/money/funds.ts";
import { forgetRent, nextRent, oweForPage, oweRent } from "../../src/org/money/owing.ts";
import { lookAgain, looked, looksDue, nextLook, statesOf } from "../../src/org/outside.ts";
import { askLater, dueSteps, messageFailed, messageOver, messageSent, nextMessage } from "../../src/org/telling.ts";
import { topicWorks } from "../../src/org/topics.ts";
import { dueToWake, notWoken, wakeSoon, woken } from "../../src/org/waking.ts";
import { ANA } from "./funds.ts";
import { stubOf, type Body } from "./harness.ts";

/** Queries that read every row of a table, and why that is what they are for. */
const WHOLE_TABLE: Record<string, string> = {
  "EXISTS (SELECT 1 FROM sleepers)": "one sleeper is enough, whichever it is",
  "DELETE FROM sleepers WHERE slept_at": "the workers asleep are few, and forgotten in an hour",
  "FROM snapshots ORDER BY seq DESC LIMIT 1": "the last by its key, which is one row",
  "SELECT id FROM organization": "the organization table has one row",
  "FROM organization WHERE paused_at IS NOT NULL": "the organization table has one row",
  "SELECT watch_at FROM organization": "the organization table has one row",
  "UPDATE organization SET watch_at": "the organization table has one row",
  "SELECT rent_from AS at FROM organization": "the organization table has one row",
  "SELECT page_at FROM organization": "the organization table has one row",
  "SELECT page_on FROM organization": "the organization table has one row",
  "SELECT page_made FROM organization": "the organization table has one row",
  "UPDATE organization SET page_": "the organization table has one row",
  "SELECT erase_at FROM organization": "the organization table has one row",
  "UPDATE organization SET erase_at": "the organization table has one row",
  "UPDATE organization SET rent_from": "the organization table has one row",
  "FROM owed WHERE units >= 1": "what is owed has a row for each of a few kinds",
  "WHERE state = 'open' AND unmet = 0 AND updated_at <= ?1": "watching for what is wrong counts every ready task, along the index of them, once an hour or after a change",
  "FROM tasks INDEXED BY tasks_repeat": "that index has only the repeating tasks that are done and have no next, which each change leaves few or none of",
  "FROM ended_credentials WHERE at": "the credentials revoked in 30 days are few",
  "FROM ended_credentials c WHERE": "the credentials revoked in 30 days are few",
  "FROM externals x INDEXED BY externals_waited": "that index has only the things outside that have not happened, which are few",
  "FROM tasks INDEXED BY tasks_deciding": "that index has only the ready tasks that are decisions, of which so many are read",
  "FROM alerts WHERE state <> 'resolved'": "the alerts that are live are few, and have an index of their own",
  "SELECT id, state, parent, not_before FROM tasks": "system_run checks every task, once a day",
  "FROM edges WHERE via IS NULL AND after_id NOT IN": "system_run checks every task, once a day",
  "AS finished_parts FROM tasks t": "system_run checks every task, once a day",
  "FROM queues ORDER BY name": "an organization declares few queues, and they are listed whole",
  "FROM capabilities ORDER BY name": "an organization declares few capabilities, and what one implies may take in any of them",
  "SELECT state, COUNT(*) AS n FROM tasks WHERE TRUE GROUP BY state": "get_outstanding counts every task by state (a covering index scan)",
  "FROM leases l JOIN tasks t ON t.id = l.task_id WHERE": "get_outstanding looks at every live lease",
  "FROM (SELECT task_id, outcome FROM attempts ORDER BY rowid DESC LIMIT 1000)": "set_policy looks back over the latest attempts, along the primary key, and no further",
  "SELECT COUNT(*) AS n FROM alert_messages": "messages are kept a day at most, and past 20 only critical ones are added",
  "UPDATE alert_messages SET act_at = ? WHERE failures > 0": "messages are kept a day at most, and past 20 only critical ones are added",
  "FROM funds": "an organization has a row or two of funds, and one for each outsider who reported in the last minutes",
  "UPDATE funds": "an organization has a row or two of funds, and one for each outsider who reported in the last minutes",
  "FROM tasks INDEXED BY tasks_asking": "that index has only the ready tasks that ask something, read the best first, and no further than there is room for",
  "FROM waited CROSS JOIN tasks t ON t.id = waited.id": "a task waits for few others, and what goes with it is chosen among them all",
  "SELECT whose, monthly FROM budgets": "a budget is set for few members, and get_usage lists them all",
  "FROM tasks ORDER BY id DESC LIMIT ?": "list_tasks without filters reads one page, newest first, along the primary key",
};

/** An OrgDb that remembers each query and its arguments. */
class RecordingDb extends OrgDb {
  readonly seen = new Map<string, SqlStorageValue[]>();
  override all<T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]): T[] {
    this.seen.set(query, args);
    return super.all<T>(query, ...args);
  }
  override run(query: string, ...args: SqlStorageValue[]): void {
    this.seen.set(query, args);
    super.run(query, ...args);
  }
}

describe("query plans", () => {
  it("no operation scans a whole table, except where listed", async () => {
    await runInDurableObject(stubOf("org_plans"), (_o, state) => {
      const db = new RecordingDb(state.storage.sql);
      let now = Date.now();
      const call = (actor: string): OrgCall => ({ org: "org_plans", actor, credential: null, queues: null, capabilities: null, payment: { payer: "ana", member: actor }, now: (now += 1000) });
      ensureOrganization(db, call("ana"));
      expectFunds(db, "funds_plans", ANA, now);
      openFunds(db, "funds_plans", ANA, 1_000_000, dueAtOnce(db, ANA).lines, now);
      const op = <N extends OrgOperationName>(name: N, actor: string, input: Body<N>): Record<string, any> => {
        // Each with its own Idempotency-Key, so the queries that keep replies are recorded too.
        const a = answer(db, name, call(actor), { organization: "org_plans", ...input }, { key: `k${String(now)}`, hash: "" });
        return a.ok ? (JSON.parse(a.json) as Record<string, any>) : {};
      };

      // Work to do: a chain, a capability, a queue, a later task.
      op("report_needed", "ana", {
        tasks: [
          { key: "a", title: "A", importance: 5, every: "1w" },
          { key: "b", title: "B", after: ["a"], queue: "docs" },
          { title: "C", needs: ["ts"], external: { source: "example", id: "c" } },
          { title: "Later", not_before: new Date(now + 3_600_000).toISOString() },
        ],
      });
      // Done; decomposed, keeping the first part; failed; released; a late report.
      const first = op("ask_for_work", "bot", {});
      op("heartbeat", "bot", { lease: first.lease.id, fence: first.lease.fence, progress: 0.5 });
      op("report_done", "bot", { lease: first.lease.id, fence: first.lease.fence, outcome: "done" });
      op("report_done", "bot", { lease: first.lease.id, fence: first.lease.fence, outcome: "done" });
      const second = op("ask_for_work", "bot", { queues: ["docs"], status: { capabilities: ["ts"], max_effort_h: 4 } });
      op("report_done", "bot", { lease: second.lease.id, fence: second.lease.fence, outcome: "decomposed", parts: [{ key: "p", title: "P1" }, { title: "P2", after: ["p"] }], keep_first: true });
      const part = op("list_my_leases", "bot", {}).leases[0];
      op("report_done", "bot", { lease: part.lease.id, fence: part.lease.fence, outcome: "failed", failure: { class: "bug" } });
      const third = op("ask_for_work", "eve", { status: { capabilities: ["ts"], max_tasks: 2 } });
      op("ask_for_work", "eve", { status: { max_tasks: 1 } });
      op("release", "eve", { lease: third.lease.id, fence: third.lease.fence, reason: "later" });
      op("ask_for_work", "eve", { status: { available_until: new Date(now - 1).toISOString() } });
      // Expiry.
      const fourth = op("ask_for_work", "mo", { status: { capabilities: ["ts"] } });
      expect(fourth.outcome).toBe("task");
      now += 24 * 3_600_000;
      onAlarm(db, now);
      // Only the funds are left to wait for.
      expect(nextAlarm(db)).toBe(nextSettling(db));
      // Something is found wrong, seen, left aside and over.
      op("set_policy", "ana", { kind: "detector", failing_after: 1 });
      watchSoon(db, now);
      now += 3_600_000;
      onAlarm(db, now);
      const wrong = op("list_alerts", "mia", { limit: 1 }).alerts[0];
      expect(wrong.state).toBe("open");
      // People are told of it.
      op("set_alert_topic", "ana", { topic: "@ana/alerts", token: "sealed" });
      op("set_alert_topic", "ana", { topic: "@ana/alerts" });
      const [step] = dueSteps(db, now + 1000);
      messageFailed(db, step!.key, "Why", now);
      messageSent(db, step!.key, "01", now);
      askLater(db, step!.key, now);
      topicWorks(db, "alert_topic");
      expect(nextMessage(db)).not.toBeNull();
      op("mute_alert", "mia", { alert: wrong.id, until: new Date(now).toISOString() });
      op("ack_alert", "mia", { alert: wrong.id });
      op("set_policy", "ana", { kind: "detector", failing_after: 0, unassignable_h: 0, untaken_h: 0, too_fast_s: 0, late_chance: 0 });
      now += 2 * 3_600_000;
      onAlarm(db, now);
      messageOver(db, step!.key);
      op("get_alert_topic", "mia", {});
      op("remove_alert_topic", "ana", {});
      expect(op("list_alerts", "mia", { state: "resolved" }).alerts.length).toBeGreaterThan(0);
      // Cancelled with its parts, and open again.
      const split = op("report_needed", "ana", { tasks: [{ title: "S", importance: 5, queue: "split" }] }).created[0].id;
      const whole = op("ask_for_work", "sam", { queues: ["split"] });
      const { parts } = op("report_done", "sam", { lease: whole.lease.id, fence: whole.lease.fence, outcome: "decomposed", parts: [{ title: "S1" }], keep_first: true });
      expect(op("cancel_task", "ana", { task: split }).cancelled).toEqual([split, ...parts]);
      expect(op("reopen_task", "ana", { task: parts[0] }).reopened).toEqual([...parts, split]);
      // Done elsewhere.
      const elsewhere = op("report_needed", "ana", { tasks: [{ title: "E" }] }).created[0].id;
      expect(op("finish_task", "sam", { task: elsewhere, notes: "Merged" }).finished).toBe(elsewhere);
      // A question, answered, and what the answer goes to.
      const [question, next] = op("report_needed", "ana", { tasks: [{ key: "q", title: "Which?", asks: { choices: ["a", "b"] } }, { title: "Go on", after: ["q"], queue: "answered" }] }).created;
      expect(op("list_questions", "sam", {}).questions.length).toBe(1);
      op("finish_task", "sam", { task: question.id, result: { choice: "a" } });
      expect(op("list_inputs", "mia", { task: next.id, limit: 1 }).inputs.length).toBe(1);
      expect(op("ask_for_work", "sam", { queues: ["answered"] }).task.inputs[0].result).toEqual({ choice: "a" });
      op("set_content_store", "ana", { key: "sealed", snapshots: true });
      op("publish_content", "sam", { text: "x" });
      op("get_content_store", "mia", {});
      op("remove_content_store", "ana", {});
      // Changed, and waiting for something else.
      expect(op("edit_task", "ana", { task: split, title: "Split", tags: ["x"], needs: ["go"] })).toMatchObject({ title: "Split", needs: ["go"] });
      expect(op("add_edge", "ana", { task: split, after: first.task.id }).id).toBe(split);
      expect(op("remove_edge", "ana", { task: split, after: first.task.id }).id).toBe(split);
      const merged = { source: "test", id: "7" };
      expect(op("add_external_edge", "ana", { task: split, external: merged }).id).toBe(split);
      expect(op("explain_task", "mia", { task: split }).waits_for_external.length).toBe(1);
      expect(op("satisfy_external", "ana", { external: merged }).waited).toBeGreaterThan(0);
      // Another organization's task, looked at.
      const theirs = { source: "org_other", id: "tsk_theirs" };
      answer(db, "add_external_edge", { ...call("ana"), reads: [theirs.source] }, { organization: "org_plans", task: split, external: theirs }, null);
      expect(nextLook(db)).not.toBeNull();
      for (const look of looksDue(db, now)) looked(db, call("system"), look, "open");
      lookAgain(db, now);
      expect(statesOf(db, [split, "tsk_none"])).toEqual({ [split]: "decomposed" });
      op("satisfy_external", "ana", { external: theirs });
      op("create_queue", "ana", { queue: "spare" });
      op("remove_queue", "ana", { queue: "spare" });
      op("set_capability", "ana", { capability: "ts", implies: ["js"] });
      op("remove_capability", "ana", { capability: "ts" });
      op("pause_organization", "ana", { reason: "a while" });
      op("resume_organization", "ana", {});
      const note = op("add_note", "sam", { task: split, text: "Harder than it looks" });
      op("list_notes", "mia", { task: split, before: note.id + 1 });
      expect(op("list_attempts", "mia", { task: split, before: 9 }).attempts.length).toBeGreaterThan(0);
      // The daily run, then its digests.
      expect(op("system_run", "ana", {}).already).toBe(false);
      expect(op("system_run", "ana", {}).already).toBe(true);
      expect(op("list_digests", "mia", { limit: 1 }).digests.length).toBe(1);
      // Asleep, and woken.
      op("set_wake_topic", "ana", { topic: "@ana/work", token: "sealed" });
      expect(op("ask_for_work", "zed", { queues: ["naps"], wake: true }).wake.topic).toBe("@ana/work");
      op("report_needed", "ana", { tasks: [{ title: "Nap", queue: "naps" }] });
      wakeSoon(db, now);
      notWoken(db, "Why", now);
      expect(dueToWake(db, now + 3_600_000).length).toBe(1);
      woken(db, [{ worker: "zed", tag: "w_" }], now);
      op("ask_for_work", "zed", { queues: ["naps"], wake: true });
      op("get_wake_topic", "mia", {});
      op("remove_wake_topic", "ana", {});
      // Every read, with every filter.
      op("get_outstanding", "mia", {});
      expect(op("get_outstanding", "mia", { queue: "split", tag: "x", within: split, reported_by: "ana", worker: "sam" }).by_state.length).toBe(TASK_STATES.length);
      expect(op("get_flow", "mia", {}).days.length).toBe(FLOW_DAYS.default);
      op("get_flow", "mia", { queue: "split", tag: "x", within: split, reported_by: "ana" });
      expect(op("forecast", "mia", {}).runs).toBeGreaterThan(0);
      op("forecast", "mia", { queue: "split", tag: "x", within: split, reported_by: "ana" });
      op("list_tasks", "mia", {});
      op("list_tasks", "mia", { queue: "docs" });
      for (const s of TASK_STATES) op("list_tasks", "mia", { state: s });
      for (const v of OPEN_VIEWS) op("list_tasks", "mia", { view: v, queue: "docs" });
      const page = op("list_tasks", "mia", { limit: 1 });
      op("list_tasks", "mia", { queue: "docs", after: page.next, limit: 2 });
      const day = new Date(now + 86_400_000).toISOString();
      for (const filter of [{ tag: "docs" }, { reported_by: "ana" }, { due_before: day }, { due_before: day, tag: "docs", reported_by: "ana" }]) {
        op("list_tasks", "mia", { ...filter, state: "open" });
        const { next } = op("list_tasks", "mia", { ...filter, limit: 1 });
        op("list_tasks", "mia", { ...filter, after: next ?? `${"due_before" in filter ? "0." : ""}${first.task.id}` });
      }
      op("search_tasks", "mia", { text: "later", state: "open", queue: "default" });
      op("search_tasks", "mia", { text: "p1" });
      for (const task of [first, second, third, fourth]) op("explain_task", "mia", { task: task.task.id });
      op("list_policies", "mia", {});
      expect(op("get_graph", "mia", { task: split, steps: 3 }).externals.length).toBe(2);
      expect(op("get_worker", "mia", { worker: "bot" }).recent.length).toBeGreaterThan(0);
      op("list_workers", "mia", { after: op("list_workers", "mia", { limit: 1 }).next });
      const events = op("list_events", "mia", { limit: 1 });
      op("list_events", "mia", { task: first.task.id, before: events.next });
      expect(op("export_organization", "ana", {}).tasks.length).toBeGreaterThan(0);
      op("set_policy", "ana", { kind: "wip", per_worker: 2 });
      // Money: a budget, what was spent, a charge taken back, and funds settled.
      op("set_budget", "ana", { principal: "bot", monthly_microdollars: 1_000_000 });
      op("set_budget", "ana", {});
      expect(op("get_usage", "ana", {}).spent_microdollars).toBeGreaterThan(0);
      // The page anyone may read.
      show(db, now, now);
      expect(makePage(db, now).finished.length).toBeGreaterThan(0);
      oweForPage(db);
      pageSoon(db, now);
      expect(nextPage(db)).toBe(now + 15 * 60_000);
      const payment = { payer: "ana", member: "ana" };
      chargeFor(db, payment, [["dba_decision", 1]], now);
      oweRent(db, now + 60 * 86_400_000);
      expect(nextRent(db)).toBeGreaterThan(now);
      expect(dueAtOnce(db, ANA).lines.map(([sku]) => sku)).toContain("storage_month");
      forgetRent(db);
      refund(db, payment, "dba_decision", now);
      expect(covers(db, new FundsShort(ANA, 5))).toBe(true);
      // What the system adds: a review, a task to split one, whose parts go to it, and what a failure calls for.
      const added = op("report_needed", "ana", { tasks: [{ key: "r", title: "Risky", tags: ["prod"], queue: "rules" }, { title: "Waits", after: ["r"], queue: "rules" }] }).created;
      const risky = op("ask_for_work", "ria", { queues: ["rules"] });
      expect(risky.task.id).toBe(added[0].id);
      op("report_done", "ria", { lease: risky.lease.id, fence: risky.lease.fence, outcome: "failed", failure: { class: "too_large" }, retry: { add_details: "More" } });
      const splitting = op("ask_for_work", "kim", { queues: ["rules"], status: { capabilities: ["decompose", "review"] } });
      expect(op("report_done", "kim", { lease: splitting.lease.id, fence: splitting.lease.fence, outcome: "decomposed", parts: [{ title: "Risky 1", tags: ["prod"] }], keep_first: true }).task).toBe(added[0].id);
      const kept = op("list_my_leases", "kim", {}).leases[0];
      op("report_done", "kim", { lease: kept.lease.id, fence: kept.lease.fence, outcome: "done", notes: "Careful" });
      op("ask_for_work", "ria", { queues: ["rules"], status: { capabilities: ["review"] } });
      expect(op("set_policy", "ana", { kind: "rule", max_task_h: 1 }).kind).toBe("rule");
      op("report_needed", "ana", { tasks: [{ title: "Vast", est: { p50: 9 }, queue: "rules" }] });
      expect(op("set_policy", "ana", { kind: "scoring", aging_days: 7 }).first.length).toBeGreaterThan(0);

      eraseAt(db, null);
      fundsToSettle(db, now, { payer: "cy", outsider: true });
      expect(fundsToSettle(db, now, ANA).length).toBe(1);
      settleLater(db, "funds_plans", now);
      fundsSettled(db, "funds_plans");

      const scans: string[] = [];
      const flat = (q: string) => q.replace(/\s+/g, " ").trim();
      for (const [query, args] of db.seen) {
        if (/^\s*INSERT/i.test(query)) continue;
        if (Object.keys(WHOLE_TABLE).some((q) => flat(query).includes(q))) continue;
        const plan = state.storage.sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...args).toArray();
        for (const { detail } of plan) {
          // SCAN reads a whole table or index; SEARCH uses one. A recursive query scans what it has found so far.
          // The full-text index says M where it is searched for a match.
          if (/VIRTUAL TABLE INDEX \d+:\S*M/.test(detail)) continue;
          if (/^SCAN /.test(detail) && !/^SCAN (s|up|down|within|json_each|CONSTANT ROW)\b/.test(detail)) scans.push(`${detail}\n    in ${flat(query)}`);
          // An index made for one query: it reads all of something to find a few.
          if (/AUTOMATIC/.test(detail)) scans.push(`${detail}\n    in ${flat(query)}`);
          // Sorting every match to return one page: the order should come from an index.
          if (/TEMP B-TREE FOR ORDER BY/.test(detail) && /\bLIMIT\b/i.test(query)) scans.push(`${detail}\n    in ${flat(query)}`);
        }
      }
      expect(scans).toEqual([]);
      // The listed exceptions are still queries the operations run.
      const queries = [...db.seen.keys()].map(flat).join("\n");
      for (const q of Object.keys(WHOLE_TABLE)) expect(queries, q).toContain(q);
    });
  });
});
