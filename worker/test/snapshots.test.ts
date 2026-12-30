// Audit snapshots (worker/src/durable/snapshots.ts): through the app, with the local stand-in for HashBin, and by the export that checks them.
import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeCid, hashAfter, isRecord, snapshotText, type AuditedEvent, type ContentStoreView, type OrganizationExport } from "@todospace/spec";
import { publishSnapshot } from "../src/durable/snapshots.ts";
import type { Env } from "../src/env.ts";
import { nextSnapshot, snapshotSoon } from "../src/org/audit.ts";
import { setContentStore } from "../src/org/content.ts";
import { d1Recorder } from "../src/providers/recorder.ts";
import { withMembers } from "./members.ts";
import { inOrg, newOrg, reply } from "./org/harness.ts";

const testEnv = env as unknown as Env;
const NOW = Date.now();
afterEach(() => {
  vi.restoreAllMocks();
});

const call = async (method: string, path: string, body?: unknown): Promise<any> => {
  const res = await SELF.fetch(`https://todospace.test/v1/organizations/${path}`, { method, headers: { authorization: "LocalDev owner" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  expect(res.status, path).toBeLessThan(300);
  return res.json();
};
const storeOf = async (org: string): Promise<ContentStoreView> => (await call("GET", `${org}/content-store`)).store;
/** The CID of a snapshot of these events. */
async function snapshotOf(org: string, events: readonly AuditedEvent[]): Promise<string> {
  let hash = org;
  for (const event of events) hash = await hashAfter(hash, event);
  return computeCid(snapshotText(hash));
}

describe("audit snapshots", () => {
  it("are published by the daily run where an owner wants them, and a changed event is found by one", async () => {
    const org = newOrg();
    await withMembers(org, []);
    await call("PUT", `${org}/content-store`, { key: "hbk_pretend" });
    await call("POST", `${org}/system/run`, {});
    expect(await storeOf(org)).toMatchObject({ snapshots: false, last_snapshot: null });

    await call("PUT", `${org}/content-store`, { snapshots: true });
    const first = await vi.waitFor(async () => {
      const { last_snapshot, snapshot_problem } = await storeOf(org);
      expect(snapshot_problem).toBeNull();
      if (last_snapshot === null) throw new Error("none yet");
      return last_snapshot;
    });
    // Left out, it stays on.
    expect((await call("PUT", `${org}/content-store`, { keep_months: 3 })).store).toMatchObject({ snapshots: true, keep_months: 3 });

    const { events, snapshots } = (await call("GET", `${org}/export?limit=1000`)) as OrganizationExport;
    expect(snapshots).toEqual([first]);
    const covered = events.filter((e) => e.seq <= first.seq);
    expect(first.ref).toBe(`t256:${await snapshotOf(org, covered)}`);
    const others = [covered.slice(1), covered.map((e, i) => (i === 0 ? { ...e, actor: "local:mallory" } : e)), [...covered].reverse()];
    for (const changed of others) expect(first.ref).not.toBe(`t256:${await snapshotOf(org, changed)}`);

    // Nothing but the hash went out: a size, and no word of whose it is.
    const sent = (await d1Recorder(testEnv.DB).list("content")).map((r) => r.payload).filter((p) => isRecord(p) && `t256:${String(p.cid)}` === first.ref);
    expect(sent).toHaveLength(1);
    expect(snapshotText("0".repeat(64))).not.toMatch(/org_/);
  });

  /** An organization that wants them, whose HashBin does as told, and is called only by the test. */
  async function wanting(events: number) {
    const org = newOrg();
    const hashbin = { down: false, sent: [] as string[] };
    const publish = (now: number) =>
      inOrg(org, async (db, _call, state) => {
        await publishSnapshot(db, {
          unseal: (x) => Promise.resolve(x),
          isPaidFor: () => Promise.resolve(true),
          transaction: (what) => {
            state.storage.transactionSync(what);
          },
          content: () => ({
            tryKey: () => Promise.resolve(),
            publish: (_key, { bytes }) => {
              if (hashbin.down) return Promise.reject(new Error("down"));
              hashbin.sent.push(new TextDecoder().decode(bytes));
              return Promise.resolve({ kept_until: now + 1, microdollars: 1 });
            },
          }),
        }, now);
        return nextSnapshot(db);
      });
    await inOrg(org, (db, by) => {
      for (let i = 0; i < events; i++) db.event(by, "content.published", null, { i });
      // Due at once, and only the test sees to it, since no call schedules the alarm.
      setContentStore(db, { ...by, now: NOW }, { organization: org, key: "sealed", snapshots: true });
    });
    return { org, hashbin, publish, soon: (now: number) => inOrg(org, (db) => (snapshotSoon(db, org, now), nextSnapshot(db))) };
  }

  it("goes on with a long history over several alarms, and makes none when nothing has happened", async () => {
    const { hashbin, publish, soon } = await wanting(11_000);
    expect(await publish(NOW)).toBe(NOW);
    expect(hashbin.sent).toEqual([]);
    expect(await publish(NOW)).toBeNull();
    expect(hashbin.sent).toHaveLength(1);
    expect(hashbin.sent[0]).toMatch(/^A snapshot of an organization's events at todospace, version 1\.\nSHA-256: [0-9a-f]{64}\n$/);
    expect(await soon(NOW + 1)).toBeNull();
  });

  it("tries again when HashBin can't be reached, for some hours, and says why", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { org, hashbin, publish, soon } = await wanting(1);
    hashbin.down = true;
    let [at, tries]: [number | null, number] = [NOW, 0];
    for (; at !== null; tries++) at = await publish(at);
    expect(tries).toBe(8);
    expect((await reply(org, "ana", "get_content_store", {})).store).toMatchObject({ last_snapshot: null, snapshot_problem: "todospace could not send it" });
    hashbin.down = false;
    expect(await soon(NOW + 1)).toBe(NOW + 1);
    expect(await publish(NOW + 1)).toBeNull();
    expect((await reply(org, "ana", "get_content_store", {})).store).toMatchObject({ last_snapshot: { seq: 2 }, snapshot_problem: null });
  });

  it("stops when the key is taken away", async () => {
    const { org, hashbin, publish } = await wanting(1);
    await reply(org, "ana", "remove_content_store", {});
    expect(await publish(NOW)).toBeNull();
    expect(hashbin.sent).toEqual([]);
  });
});
