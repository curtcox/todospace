import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computeCid } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { ApiError } from "../src/errors.ts";
import { providers } from "../src/providers/index.ts";
import { localLedgerAdmin } from "../src/providers/local.ts";
import { isPrivateHost, providerFetch } from "../src/providers/http.ts";
import { d1Recorder } from "../src/providers/recorder.ts";

const testEnv = env as unknown as Env;
const reasonOf = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof ApiError ? e.detail.reason : String(e);
  }
  return null;
};

describe("provider selection", () => {
  it("uses local stand-ins in local and test environments", () => {
    expect(() => providers(testEnv)).not.toThrow();
  });

  it("refuses local stand-ins elsewhere, unknown values, and providers not built yet", () => {
    expect(reasonOf(() => providers({ ...testEnv, ENVIRONMENT: "production" }))).toBe("local_provider_refused");
    expect(reasonOf(() => providers({ ...testEnv, LEDGER_PROVIDER: "piggybank" }))).toBe("bad_provider_config");
    expect(reasonOf(() => providers({ ...testEnv, MESSAGING_PROVIDER: "subetha" }))).toBe("provider_not_built");
  });
});

describe("the local ledger", () => {
  it("allows payers without a balance, and records what it did", async () => {
    const { ledger } = providers(testEnv);
    expect(await ledger.reserve({ payer: "acct_a", id: "r1", microdollars: 50, atLeast: 50 })).toEqual({ ok: true, microdollars: 50 });
    await ledger.commit({ payer: "acct_a", id: "r1" }, 30);
    const actions = (await d1Recorder(testEnv.DB).list("ledger")).map((r) => r.action);
    expect(actions).toEqual(["reserve", "commit"]);
  });

  it("enforces a balance set for a payer, refunding what commits and releases leave over", async () => {
    await SELF.fetch("https://todospace.test/dev/ledger/acct_b", { method: "PUT", body: JSON.stringify({ microdollars: 100 }) });
    const { ledger } = providers(testEnv);
    expect(await ledger.reserve({ payer: "acct_b", id: "r2", microdollars: 80, atLeast: 80 })).toEqual({ ok: true, microdollars: 80 });
    expect(await ledger.reserve({ payer: "acct_b", id: "r3", microdollars: 80, atLeast: 80 })).toEqual({ ok: false, topup_url: null });
    await ledger.commit({ payer: "acct_b", id: "r2" }, 20); // 60 back
    expect(await ledger.reserve({ payer: "acct_b", id: "r4", microdollars: 80, atLeast: 80 })).toEqual({ ok: true, microdollars: 80 });
    await ledger.commit({ payer: "acct_b", id: "r4" }, 0); // 80 back
    expect(await localLedgerAdmin(testEnv.DB).balance("acct_b")).toBe(80);
  });

  it("gives what a payer has when that is enough, and settles nothing twice", async () => {
    await localLedgerAdmin(testEnv.DB).setBalance("acct_f", 70);
    const { ledger } = providers(testEnv);
    expect(await ledger.reserve({ payer: "acct_f", id: "r7", microdollars: 100, atLeast: 50 })).toEqual({ ok: true, microdollars: 70 });
    for (const _ of [1, 2]) await ledger.commit({ payer: "acct_f", id: "r7" }, 30);
    await ledger.commit({ payer: "acct_f", id: "never made" }, 30);
    expect(await ledger.allowance("acct_f")).toBe(40);
  });

  it("treats a repeated reservation id as the same reservation", async () => {
    await SELF.fetch("https://todospace.test/dev/ledger/acct_c", { method: "PUT", body: JSON.stringify({ microdollars: 100 }) });
    const { ledger } = providers(testEnv);
    await ledger.reserve({ payer: "acct_c", id: "r5", microdollars: 60, atLeast: 60 });
    expect(await ledger.reserve({ payer: "acct_c", id: "r5", microdollars: 60, atLeast: 60 })).toEqual({ ok: true, microdollars: 60 });
    expect(await localLedgerAdmin(testEnv.DB).balance("acct_c")).toBe(40);
  });

  it("refuses to settle above the reservation", async () => {
    const { ledger } = providers(testEnv);
    await ledger.reserve({ payer: "acct_d", id: "r6", microdollars: 10, atLeast: 10 });
    await expect(ledger.commit({ payer: "acct_d", id: "r6" }, 11)).rejects.toThrow("exceeds");
  });
});

describe("the other stand-ins", () => {
  it("record publishes, jobs and content, with real CIDs", async () => {
    const p = providers(testEnv);
    await p.messaging.publish({ topic: "@owner/todospace_o1_alerts", title: "Stale lease", priority: 4, idempotencyKey: "a1" });
    await p.scheduler.putJob({ name: "todospace--o1-nightly", cron: "17 3 * * *", timezone: "UTC", url: "https://todospace.test/v1/orgs/o1/system/run" });
    const bytes = new TextEncoder().encode("evidence");
    expect(await p.content.publish(bytes, { retentionMonths: 1 })).toEqual({ cid: await computeCid(bytes) });
    const res = await SELF.fetch("https://todospace.test/dev/recordings");
    const { recordings } = (await res.json()) as { recordings: { provider: string; action: string }[] };
    expect(recordings.map((r) => `${r.provider}:${r.action}`)).toEqual(["messaging:publish", "scheduler:put_job", "content:publish"]);
  });
});

describe("dev routes", () => {
  it("filter, clear and validate", async () => {
    await providers(testEnv).messaging.publish({ topic: "t", title: "x", priority: 3, idempotencyKey: "b1" });
    const only = (await (await SELF.fetch("https://todospace.test/dev/recordings?provider=scheduler")).json()) as { recordings: unknown[] };
    expect(only.recordings).toEqual([]);
    expect((await SELF.fetch("https://todospace.test/dev/recordings?provider=nope")).status).toBe(422);
    expect((await SELF.fetch("https://todospace.test/dev/ledger/x", { method: "PUT", body: JSON.stringify({ microdollars: -1 }) })).status).toBe(422);
    await localLedgerAdmin(testEnv.DB).setBalance("acct_e", 5);
    await SELF.fetch("https://todospace.test/dev/recordings", { method: "DELETE" });
    expect(((await (await SELF.fetch("https://todospace.test/dev/recordings")).json()) as { recordings: unknown[] }).recordings).toEqual([]);
    expect(await localLedgerAdmin(testEnv.DB).balance("acct_e")).toBeNull();
  });
});

describe("outbound HTTP", () => {
  it("knows private hosts", () => {
    const isPrivate = (h: string) => isPrivateHost(new URL(`https://${h}/`).hostname);
    const inside = ["localhost", "a.localhost", "x.internal", "printer.local", "0.0.0.0", "10.1.2.3", "127.0.0.1", "127.1", "2130706433", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "239.1.1.1"];
    const insideV6 = ["[::]", "[::1]", "[fd00::1]", "[fe80::1]", "[fe90::1]", "[ff02::1]", "[::ffff:10.0.0.1]", "[::ffff:127.0.0.1]"];
    for (const h of [...inside, ...insideV6]) expect([h, isPrivate(h)]).toEqual([h, true]);
    // A name says nothing by how it starts.
    const names = ["example.com", "fcbarcelona.com", "fd.example", "10.example.com", "localhost.example.com", "internal.example.com"];
    for (const h of [...names, "172.32.0.1", "8.8.8.8", "100.128.0.1", "[2606:4700::1111]", "[::ffff:8.8.8.8]"]) expect([h, isPrivate(h)]).toEqual([h, false]);
  });

  it("refuses plain HTTP and private hosts outside local mode", async () => {
    const prod = { ...testEnv, ENVIRONMENT: "production" as const };
    await expect(providerFetch(prod, "http://example.com/x")).rejects.toMatchObject({ detail: { reason: "insecure_provider_url" } });
    await expect(providerFetch(prod, "https://10.0.0.1/x")).rejects.toMatchObject({ detail: { reason: "private_provider_host" } });
  });
});
