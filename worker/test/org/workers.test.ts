// What is known of workers (worker/src/org/workers.ts): list_workers.
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { MINUTE_MS } from "@todospace/spec";
import { withMembers } from "../members.ts";
import { ORG_MIGRATIONS } from "../../src/org/schema.ts";
import { inOrg, newOrg, reply, run } from "./harness.ts";

const none = { done: 0, decomposed: 0, failed: 0, released: 0, expired: 0, revoked: 0 };

describe("list_workers", () => {
  it("shows what each said when it last asked, a page at a time", async () => {
    const org = newOrg();
    const now = Date.now();
    const status = { capabilities: ["TS", "gpu"], load: 0.5, note: "low on tokens" };
    const ask = (who: string, said: object, at: number, dryRun = false) => run(org, who, "ask_for_work", { status: said }, { now: at, dryRun });
    const seen = async () => (await reply(org, "mia", "list_workers", {})).workers.map((w) => [w.worker, Date.parse(w.asked_at) - now, w.said]);
    await ask("bot", status, now);
    await ask("ann", {}, now);
    expect(await seen()).toEqual([["ann", 0, {}], ["bot", 0, status]]);
    // The same again is not worth a write until a minute has passed; anything new is.
    await ask("bot", status, now + 1000);
    await ask("ann", { load: 1 }, now + 1000);
    await ask("ann", { load: 0 }, now + 2000, true);
    expect(await seen()).toEqual([["ann", 1000, { load: 1 }], ["bot", 0, status]]);
    await ask("bot", status, now + MINUTE_MS);
    expect((await seen())[1]).toEqual(["bot", MINUTE_MS, status]);

    const first = await reply(org, "mia", "list_workers", { limit: 1 });
    expect([first.workers.map((w) => w.worker), first.next]).toEqual([["ann"], "ann"]);
    const second = await reply(org, "mia", "list_workers", { limit: 1, after: "ann" });
    expect([second.workers.map((w) => w.worker), second.next]).toEqual([["bot"], null]);
  });

  it("counts how attempts ended, in all and by capability", async () => {
    const org = newOrg();
    await reply(org, "ana", "report_needed", { tasks: [{ title: "A", needs: ["ts", "gpu"], importance: 5 }, { title: "B", needs: ["ts"], importance: 4 }, { title: "C", importance: 3 }, { title: "D", importance: 2 }] });
    const ask = async () => {
      const got = await reply(org, "bot", "ask_for_work", { status: { capabilities: ["ts", "gpu"] } });
      if (got.outcome !== "task") throw new Error("expected a task");
      return { lease: got.lease.id, fence: got.lease.fence };
    };
    await reply(org, "bot", "report_done", { ...(await ask()), outcome: "done" });
    await reply(org, "bot", "report_done", { ...(await ask()), outcome: "failed", failure: { class: "bug" } });
    await reply(org, "bot", "release", { ...(await ask()), reason: "later" });
    await ask();
    const want = { holding: 1, attempts: { ...none, done: 1, failed: 1, released: 1 }, demonstrated: [{ capability: "gpu", done: 1, failed: 0 }, { capability: "ts", done: 1, failed: 1 }] };
    const [bot] = (await reply(org, "mia", "list_workers", {})).workers;
    expect(bot).toMatchObject({ worker: "bot", ...want });
    // One worker is shown the same, with what it holds and its attempts, the newest first.
    const { leases, recent, ...one } = await reply(org, "mia", "get_worker", { worker: "bot" });
    expect(one).toEqual(bot);
    expect(leases).toMatchObject([{ worker: "bot", title: "C" }]);
    expect(recent.map((a) => [a.title, a.number, a.outcome])).toEqual([["C", 2, null], ["C", 1, "released"], ["B", 1, "failed"], ["A", 1, "done"]]);
    expect(await run(org, "mia", "get_worker", { worker: "ana" })).toMatchObject({ ok: false, error: { code: "not_found" } });

    // The migration counts the attempts there were in the same way. Emptied rather than dropped: an
    // ask reads no further than it must, and SQLite drops nothing while a read is open.
    await inOrg(org, (_db, _call, { storage: { sql } }) => {
      for (const table of ["workers", "worker_attempts"]) sql.exec(`DELETE FROM ${table}`);
      const migration = ORG_MIGRATIONS.find((m) => m.includes("worker_attempts"))!;
      sql.exec(migration.slice(migration.indexOf("INSERT INTO workers")));
    });
    expect((await reply(org, "mia", "list_workers", {})).workers).toMatchObject([{ worker: "bot", said: {}, ...want }]);
  });

  it("is not for workers", async () => {
    const org = newOrg();
    await withMembers(org, ["bot"]);
    const status = async (who: string) => (await SELF.fetch(`https://todospace.test/v1/organizations/${org}/workers`, { headers: { authorization: `LocalDev ${who}` } })).status;
    expect([await status("bot"), await status("owner")]).toEqual([403, 200]);
  });
});
