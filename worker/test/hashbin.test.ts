// Publishing texts at HashBin: the adapter (worker/src/providers/hashbin.ts) against a small one,
// and publish_content through the app, where the local stand-in takes its place.
import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, computeCid, verifyCid } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { hashbinContent } from "../src/providers/hashbin.ts";
import { d1Recorder } from "../src/providers/recorder.ts";
import { withMembers } from "./members.ts";

const testEnv = env as unknown as Env;
const KEY = ["hbk", "test", "owner"].join("_");
const NOW = Date.parse("2027-01-01T00:00:00Z");

/** As HashBin's documentation has it: the key first, then the bytes and their CID, then the price, then the balance. */
function fakeHashbin() {
  const kept = new Map<string, { expires_at: string }>();
  const hashbin = { calls: [] as string[], uploads: [] as string[], kept, down: false, broke: false };
  const refusal = (status: number, error: string, message?: string) => Response.json({ error, message }, { status });
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { origin, pathname, searchParams } = new URL(request.url);
    const cid = pathname.split("/")[3] ?? "";
    hashbin.calls.push(`${request.method} ${origin}${pathname.replace(cid, "{cid}")}`);
    if (hashbin.down) return new Response("<h1>Bad gateway</h1>", { status: 502 });
    if (request.method === "GET") return kept.has(cid) ? Response.json({ cid, ...kept.get(cid) }) : refusal(404, "Content not found");
    if (request.headers.get("authorization") !== `ApiKey ${KEY}`) return refusal(401, "Unauthorized", "Authentication required");
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!(await verifyCid(cid, bytes))) return refusal(400, "cid_mismatch");
    if (Number(searchParams.get("max_cost_cents")) < 0.0465) return refusal(409, "max_cost_exceeded");
    if (hashbin.broke) return refusal(402, "insufficient_balance", "Your account balance is too low.");
    hashbin.uploads.push(`${request.headers.get("content-type") ?? ""} ${searchParams.get("retention_months") ?? ""}`);
    kept.set(cid, { expires_at: new Date(NOW + Number(searchParams.get("retention_months")) * 30 * DAY_MS).toISOString() });
    return Response.json({ cid, ...kept.get(cid), cost_cents: 0.0465 }, { status: 201 });
  };
  return { hashbin, fetch };
}

describe("the HashBin adapter", () => {
  const { hashbin, fetch } = fakeHashbin();
  const content = hashbinContent({ ...testEnv, ENVIRONMENT: "production" });
  const upload = async (text: string) => ({ cid: await computeCid(text), bytes: new TextEncoder().encode(text), type: "text/markdown; charset=utf-8", keep_months: 12, now: NOW });
  beforeEach(() => {
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    hashbin.down = hashbin.broke = false;
  });

  it("tries a key without paying or keeping anything", async () => {
    await content.tryKey(KEY);
    expect(hashbin).toMatchObject({ calls: ["POST https://hashbin.org/api/content/{cid}/upload"], uploads: [] });
    expect(hashbin.kept.size).toBe(0);
    await expect(content.tryKey("hbk_other")).rejects.toMatchObject({ code: "conflict", message: "HashBin refused: Authentication required", detail: { reason: "content_refused" } });
  });

  it("publishes a text once, says until when, and pays again only once it is near its end", async () => {
    const text = await upload("What was found. ".repeat(10));
    const first = await content.publish(KEY, text);
    expect(first).toEqual({ kept_until: NOW + 360 * DAY_MS, microdollars: 465 });
    expect(await content.publish(KEY, text)).toEqual({ ...first, microdollars: 0 });
    expect(hashbin.uploads).toEqual(["text/markdown; charset=utf-8 12"]);
    expect((await content.publish(KEY, { ...text, now: NOW + 300 * DAY_MS })).microdollars).toBe(465);
  });

  it("tells what may work later from what is refused", async () => {
    const text = await upload("Something else that was found. ".repeat(10));
    hashbin.broke = true;
    await expect(content.publish(KEY, text)).rejects.toMatchObject({ code: "conflict", message: "HashBin refused: Your account balance is too low." });
    hashbin.down = true;
    await expect(content.publish(KEY, text)).rejects.toMatchObject({ code: "unavailable", detail: { reason: "content_unavailable" } });
  });
});

describe("publish_content", () => {
  const call = async (name: string, method: string, path: string, body?: unknown) => {
    const res = await SELF.fetch(`https://todospace.test/v1/organizations/${path}`, { method, headers: { authorization: `LocalDev ${name}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it("is for an owner to allow, and then answers a link anyone can read", async () => {
    const org = `org_${crypto.randomUUID()}`;
    await withMembers(org, ["bot"]);
    const text = "# Findings\n\nIt was the cache, which kept what it should have dropped.";
    expect(await call("bot", "POST", `${org}/content`, { text })).toMatchObject({ status: 409, body: { error: { reason: "no_content_store" } } });
    expect((await call("bot", "PUT", `${org}/content-store`, { key: KEY })).status).toBe(403);
    expect(await call("owner", "PUT", `${org}/content-store`, {})).toMatchObject({ status: 409 });
    expect(await call("owner", "PUT", `${org}/content-store`, { key: KEY, keep_months: 3 })).toMatchObject({ status: 200, body: { store: { keep_months: 3, set_by: "local:owner" } } });

    const first = await call("bot", "POST", `${org}/content`, { text, type: "text/markdown" });
    const cid = await computeCid(text);
    expect(first).toMatchObject({ status: 200, body: { ref: `t256:${cid}`, url: `https://256t.us/${cid}`, bytes: 69 } });
    expect(first.body.microdollars).toBeGreaterThan(0);
    expect((await call("bot", "POST", `${org}/content`, { text })).body.microdollars).toBe(0);
    const sent = (await d1Recorder(testEnv.DB).list("content")).map((r) => r.payload);
    expect(sent).toEqual([{ cid, size: 69, type: "text/markdown; charset=utf-8", keep_months: 3 }]);
    // Who made what public is kept; the key is told to nobody.
    const { events } = (await call("owner", "GET", `${org}/events`)).body as { events: { type: string; data: unknown }[] };
    expect(events.filter((e) => e.type === "content.published").map((e) => e.data)).toEqual([{ cid, bytes: 69 }]);
    expect(JSON.stringify([events, (await call("bot", "GET", `${org}/content-store`)).body])).not.toContain(KEY);

    // What its link can hold goes nowhere.
    expect((await call("bot", "POST", `${org}/content`, { text: "port 8443" })).body).toEqual({ ref: `t256:${await computeCid("port 8443")}`, url: null, bytes: 9, kept_until: null, microdollars: 0 });
    expect(await call("bot", "POST", `${org}/content`, { text: `log in with ${["gh", "p_", "a1B".repeat(12)].join("")}` })).toMatchObject({ status: 422, body: { error: { reason: "contains_secret" } } });

    expect((await call("owner", "DELETE", `${org}/content-store`)).body).toEqual({ store: null });
    expect((await call("bot", "POST", `${org}/content`, { text })).status).toBe(409);
  });
});
