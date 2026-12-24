// The OrgDO's incremental readiness (worker/src/org/graph.ts) against the pure definition
// (worker/src/analysis/readiness.ts), through the full graph check.
import { describe, expect, it } from "vitest";
import { readiness } from "../../src/analysis/readiness.ts";
import { ApiError } from "../../src/errors.ts";
import { decompose, insertTasks } from "../../src/org/adding.ts";
import { addEdge, checkGraph, removeEdge, snapshot } from "../../src/org/graph.ts";
import type { OrgCall, OrgDb } from "../../src/org/db.ts";
import { externalId, satisfyExternal } from "../../src/org/outside.ts";
import { changeState } from "../../src/org/state.ts";
import { inOrg, newOrg } from "./harness.ts";

/** An open task is done: someone had it first. */
function finish(db: OrgDb, call: OrgCall, id = ""): void {
  changeState(db, call, id, "leased");
  changeState(db, call, id, "done");
}

describe("inserting tasks", () => {
  it("counts unmet prerequisites, by key or id, and keeps them as tasks finish", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [a, b] = insertTasks(db, call, [{ key: "a", title: "A", after: ["b"] }, { key: "b", title: "B" }]);
      const [c] = insertTasks(db, call, [{ title: "C", after: [a ?? "", b ?? ""] }]);
      expect(readiness(snapshot(db), call.now).views).toEqual({ [a ?? ""]: "blocked", [b ?? ""]: "ready", [c ?? ""]: "blocked" });
      expect(checkGraph(db, call.now)).toEqual([]);
      finish(db, call, b);
      changeState(db, call, a ?? "", "cancelled");
      expect(readiness(snapshot(db), call.now).views).toEqual({ [c ?? ""]: "ready" });
      expect(checkGraph(db, call.now)).toEqual([]);
    });
  });

  it("refuses unknown references and repeated keys", async () => {
    await inOrg(newOrg(), (db, call) => {
      expect(() => insertTasks(db, call, [{ title: "A", after: ["tsk_nope"] }])).toThrow(/no task or key tsk_nope/);
      expect(() => insertTasks(db, call, [{ key: "k", title: "A" }, { key: "k", title: "B" }])).toThrow(/used twice/);
      expect(() => insertTasks(db, call, [{ title: "A", parent: "tsk_nope" }])).toThrow(/no task tsk_nope/);
    });
  });

  it("refuses a cycle, and the transaction leaves nothing behind", async () => {
    await inOrg(newOrg(), (db, call, { storage }) => {
      expect(() => storage.transactionSync(() => insertTasks(db, call, [{ key: "a", title: "A", after: ["b"] }, { key: "b", title: "B", after: ["a"] }]))).toThrow(/wait for itself/);
      expect(snapshot(db).tasks).toEqual([]);
    });
  });

  it("refuses parts under a task that is not decomposed", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [p] = insertTasks(db, call, [{ title: "P" }]);
      expect(() => insertTasks(db, call, [{ title: "part", parent: p ?? "" }])).toThrow(/parent_not_decomposed|decomposed task/);
    });
  });
});

describe("decomposition", () => {
  it("makes the parent wait for its parts, which inherit its prerequisites, and rolls it up when they finish", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [p, x] = insertTasks(db, call, [{ key: "p", title: "P" }, { title: "X", after: ["p"] }]);
      const [q, r] = decompose(db, call, p ?? "", [{ key: "q", title: "Q" }, { title: "R", after: ["q"] }]);
      expect(readiness(snapshot(db), call.now).views).toEqual({ [x ?? ""]: "blocked", [q ?? ""]: "ready", [r ?? ""]: "blocked" });
      finish(db, call, q);
      expect(checkGraph(db, call.now)).toEqual([]);
      finish(db, call, r);
      expect(snapshot(db).tasks.find((t) => t.id === p)?.state).toBe("done");
      expect(readiness(snapshot(db), call.now).views).toEqual({ [x ?? ""]: "ready" });
      expect(checkGraph(db, call.now)).toEqual([]);
    });
  });

  it("refuses a part that would wait for its own parent", async () => {
    await inOrg(newOrg(), (db, call) => {
      const [p] = insertTasks(db, call, [{ title: "P" }]);
      expect(() => decompose(db, call, p ?? "", [{ title: "Q", after: [p ?? ""] }])).toThrow(/wait for itself/);
    });
  });
});

describe("the full graph check", () => {
  it("agrees with the incremental counts through a long random history", async () => {
    await inOrg(newOrg(), (db, call) => {
      let seed = 7;
      const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
      const pick = <T>(xs: readonly T[]): T | undefined => xs[Math.floor(random() * xs.length)];
      const counts = { added: 0, removed: 0, cycles: 0, outside: 0, happened: 0 };
      for (let step = 0; step < 320; step++) {
        const open = snapshot(db).tasks.filter((t) => t.state === "open").map((t) => t.id);
        const all = snapshot(db).tasks.map((t) => t.id);
        const roll = random();
        const whole = new Set(snapshot(db).tasks.map((t) => t.parent));
        const finished = snapshot(db).tasks.filter((t) => (t.state === "done" || t.state === "cancelled") && !whole.has(t.id)).map((t) => t.id);
        const again = random() < 0.15 ? pick(finished) : undefined;
        const change = random();
        const declared = pick(snapshot(db).edges);
        if (again !== undefined) changeState(db, call, again, "open");
        else if (random() < 0.1 && all.length > 0) {
          addEdge(db, call, pick(all) ?? "", externalId(db, call, { source: "test", id: String(step % 9) }));
          counts.outside++;
        } else if (random() < 0.08) {
          satisfyExternal(db, call, { organization: call.org, external: { source: "test", id: String(step % 9) } });
          counts.happened++;
        } else if (change < 0.2 && all.length > 1) {
          try {
            addEdge(db, call, pick(all) ?? "", pick(all) ?? "");
            counts.added++;
          } catch (e) {
            if (!(e instanceof ApiError && e.detail.reason === "cycle")) throw e;
            counts.cycles++;
          }
        } else if (change < 0.35 && declared !== undefined) {
          removeEdge(db, call, ...declared);
          counts.removed++;
        }
        else if (roll < 0.4 || open.length === 0) {
          const after = all.length ? [...new Set([pick(all), pick(all)].filter((x): x is string => x !== undefined))] : [];
          insertTasks(db, call, [{ title: `t${step}`, after }]);
        } else if (roll < 0.55) {
          const id = pick(open) ?? "";
          decompose(db, call, id, [{ key: "a", title: `${step}a` }, { title: `${step}b`, after: random() < 0.5 ? ["a"] : [] }]);
        } else if (random() < 0.8) finish(db, call, pick(open));
        else changeState(db, call, pick(open) ?? "", "cancelled");
        expect(checkGraph(db, call.now), `after step ${step}`).toEqual([]);
      }
      expect(Math.min(...Object.values(counts)), JSON.stringify(counts)).toBeGreaterThan(5);
    });
  });
});
