// The OrgDO's incremental readiness (worker/src/org/graph.ts) against the pure definition
// (worker/src/analysis/readiness.ts), through the full graph check.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { OrgDO } from "../../src/durable/organization.ts";
import type { Env } from "../../src/env.ts";
import { readiness } from "../../src/analysis/readiness.ts";
import { OrgDb, type OrgCall } from "../../src/org/db.ts";
import { checkGraph, decompose, finishTask, insertTasks, snapshot } from "../../src/org/graph.ts";

const orgs = (env as unknown as Env).ORG;

/** Run against a fresh organization, inside one transaction as the object runs every call. */
async function inOrg(f: (db: OrgDb, call: OrgCall, tx: <T>(g: () => T) => T) => void): Promise<void> {
  const org = `org_${crypto.randomUUID()}`;
  await runInDurableObject(orgs.get(orgs.idFromName(org)), (_o: OrgDO, state) => {
    f(new OrgDb(state.storage.sql), { org, actor: "ana", now: 1_000 }, (g) => state.storage.transactionSync(g));
  });
}

describe("inserting tasks", () => {
  it("counts unmet prerequisites, by key or id, and keeps them as tasks finish", async () => {
    await inOrg((db, call) => {
      const [a, b] = insertTasks(db, call, [{ key: "a", title: "A", after: ["b"] }, { key: "b", title: "B" }]);
      const [c] = insertTasks(db, call, [{ title: "C", after: [a ?? "", b ?? ""] }]);
      expect(readiness(snapshot(db), call.now).views).toEqual({ [a ?? ""]: "blocked", [b ?? ""]: "ready", [c ?? ""]: "blocked" });
      expect(checkGraph(db, call.now)).toEqual([]);
      finishTask(db, call, b ?? "", "done");
      finishTask(db, call, a ?? "", "cancelled");
      expect(readiness(snapshot(db), call.now).views).toEqual({ [c ?? ""]: "ready" });
      expect(checkGraph(db, call.now)).toEqual([]);
    });
  });

  it("refuses unknown references and repeated keys", async () => {
    await inOrg((db, call) => {
      expect(() => insertTasks(db, call, [{ title: "A", after: ["tsk_nope"] }])).toThrow(/no task or key tsk_nope/);
      expect(() => insertTasks(db, call, [{ key: "k", title: "A" }, { key: "k", title: "B" }])).toThrow(/used twice/);
      expect(() => insertTasks(db, call, [{ title: "A", parent: "tsk_nope" }])).toThrow(/no task tsk_nope/);
    });
  });

  it("refuses a cycle, and the transaction leaves nothing behind", async () => {
    await inOrg((db, call, tx) => {
      expect(() => tx(() => insertTasks(db, call, [{ key: "a", title: "A", after: ["b"] }, { key: "b", title: "B", after: ["a"] }]))).toThrow(/wait for itself/);
      expect(snapshot(db).tasks).toEqual([]);
    });
  });

  it("refuses parts under a task that is not decomposed", async () => {
    await inOrg((db, call) => {
      const [p] = insertTasks(db, call, [{ title: "P" }]);
      expect(() => insertTasks(db, call, [{ title: "part", parent: p ?? "" }])).toThrow(/parent_not_decomposed|decomposed task/);
    });
  });
});

describe("decomposition", () => {
  it("makes the parent wait for its parts, which inherit its prerequisites, and rolls it up when they finish", async () => {
    await inOrg((db, call) => {
      const [p, x] = insertTasks(db, call, [{ key: "p", title: "P" }, { title: "X", after: ["p"] }]);
      const [q, r] = decompose(db, call, p ?? "", [{ key: "q", title: "Q" }, { title: "R", after: ["q"] }]);
      expect(readiness(snapshot(db), call.now).views).toEqual({ [x ?? ""]: "blocked", [q ?? ""]: "ready", [r ?? ""]: "blocked" });
      finishTask(db, call, q ?? "", "done");
      expect(checkGraph(db, call.now)).toEqual([]);
      finishTask(db, call, r ?? "", "done");
      expect(snapshot(db).tasks.find((t) => t.id === p)?.state).toBe("done");
      expect(readiness(snapshot(db), call.now).views).toEqual({ [x ?? ""]: "ready" });
      expect(checkGraph(db, call.now)).toEqual([]);
    });
  });

  it("refuses a part that would wait for its own parent", async () => {
    await inOrg((db, call) => {
      const [p] = insertTasks(db, call, [{ title: "P" }]);
      expect(() => decompose(db, call, p ?? "", [{ title: "Q", after: [p ?? ""] }])).toThrow(/wait for itself/);
    });
  });
});

describe("the full graph check", () => {
  it("agrees with the incremental counts through a long random history", async () => {
    await inOrg((db, call) => {
      let seed = 7;
      const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      const pick = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(random() * xs.length)];
      for (let step = 0; step < 120; step++) {
        const open = snapshot(db).tasks.filter((t) => t.state === "open").map((t) => t.id);
        const all = snapshot(db).tasks.map((t) => t.id);
        const roll = random();
        if (roll < 0.4 || open.length === 0) {
          const after = all.length ? [...new Set([pick(all), pick(all)].filter((x): x is string => x !== undefined))] : [];
          insertTasks(db, call, [{ title: `t${step}`, after }]);
        } else if (roll < 0.55) {
          const id = pick(open) ?? "";
          decompose(db, call, id, [{ key: "a", title: `${step}a` }, { title: `${step}b`, after: random() < 0.5 ? ["a"] : [] }]);
        } else {
          finishTask(db, call, pick(open) ?? "", random() < 0.8 ? "done" : "cancelled");
        }
        expect(checkGraph(db, call.now), `after step ${step}`).toEqual([]);
      }
    });
  });
});
