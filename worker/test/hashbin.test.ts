// Publishing texts and files at HashBin: the adapter (worker/src/providers/hashbin.ts) against a small one,
// and publish_content through the app, where the local stand-in takes its place.
import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, MOST, computeCid, encodeBytes, verifyCid } from "@todospace/spec";
import type { Env } from "../src/env.ts";
import { hashbinContent } from "../src/providers/hashbin.ts";
import { d1Recorder } from "../src/providers/recorder.ts";
import { tool } from "./mcp-client.ts";
import { withMembers } from "./members.ts";

const testEnv = env as unknown as Env;
const KEY = ["hbk", "test", "owner"].join("_");
const NOW = Date.parse("2027-01-01T00:00:00Z");

/** As HashBin answers: the key first, then the bytes and their CID, then the price, then the balance. It says what it charged exactly, and in cents rounded up. */
function fakeHashbin() {
  const kept = new Map<string, { expires_at: string }>();
  const hashbin = { calls: [] as string[], uploads: [] as string[], kept, down: false, broke: false, wholeCents: false };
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
    return Response.json({ cid, ...kept.get(cid), cost_cents: 1, ...(hashbin.wholeCents ? {} : { cost_microdollars: 466 }) }, { status: 201 });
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
    hashbin.down = hashbin.broke = hashbin.wholeCents = false;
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
    expect(first).toEqual({ kept_until: NOW + 360 * DAY_MS, microdollars: 466 });
    expect(await content.publish(KEY, text)).toEqual({ ...first, microdollars: 0 });
    expect(hashbin.uploads).toEqual(["text/markdown; charset=utf-8 12"]);
    expect((await content.publish(KEY, { ...text, now: NOW + 300 * DAY_MS })).microdollars).toBe(466);
  });

  it("says the whole cents of a HashBin that says no more", async () => {
    hashbin.wholeCents = true;
    expect((await content.publish(KEY, await upload("What else was found. ".repeat(10)))).microdollars).toBe(10_000);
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

  it("takes a file, whose link has the CID of its exact bytes", async () => {
    const org = `org_${crypto.randomUUID()}`;
    await withMembers(org, ["bot"]);
    await call("owner", "PUT", `${org}/content-store`, { key: KEY });
    const publish = (body: unknown) => call("bot", "POST", `${org}/content`, body);
    const lastSent = async () => (await d1Recorder(testEnv.DB).list("content")).map((r) => r.payload as { cid: string; type: string; size: number }).find((p) => p.cid === cid);
    // Every byte there is, so not text.
    const image = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) % 256);
    let cid = await computeCid(image);
    expect(await publish({ file: encodeBytes(image), type: "image/png" })).toMatchObject({ status: 200, body: { ref: `t256:${cid}`, url: `https://256t.us/${cid}`, bytes: 1000 } });
    expect(await lastSent()).toMatchObject({ type: "image/png", size: 1000 });

    // A file nobody says the kind of, and one that is text: the same content as a text has the same link.
    const other = image.slice(1);
    cid = await computeCid(other);
    expect((await publish({ file: encodeBytes(other) })).status).toBe(200);
    expect((await lastSent())?.type).toBe("application/octet-stream");
    const text = "# Übersicht\n\n".repeat(8);
    cid = await computeCid(text);
    expect((await publish({ file: encodeBytes(new TextEncoder().encode(text)), type: "text/markdown" })).body.ref).toBe(`t256:${cid}`);
    expect((await lastSent())?.type).toBe("text/markdown; charset=utf-8");
    expect((await publish({ text, type: "text/markdown" })).body).toMatchObject({ ref: `t256:${cid}`, microdollars: 0 });

    // The largest there may be, over MCP.
    const most = new Uint8Array(MOST.file_bytes).fill(7);
    cid = await computeCid(most);
    const { structuredContent } = await tool("publish_content", { organization: org, file: encodeBytes(most), type: "application/pdf" }, { as: "bot" });
    expect(structuredContent).toMatchObject({ ref: `t256:${cid}`, bytes: MOST.file_bytes });
    expect(await lastSent()).toMatchObject({ type: "application/pdf", size: MOST.file_bytes });
  });

  it("refuses what is no file, too large, or given beside a text", async () => {
    const org = `org_${crypto.randomUUID()}`;
    await withMembers(org, ["bot"]);
    await call("owner", "PUT", `${org}/content-store`, { key: KEY });
    const problem = async (body: unknown) => {
      const r = await call("bot", "POST", `${org}/content`, body);
      return [r.status, r.body.error?.problems?.[0]?.path];
    };
    expect(await problem({})).toEqual([422, "text"]);
    expect(await problem({ text: "a", file: "YQ==" })).toEqual([422, "file"]);
    for (const file of ["", "a b", "YWJjZ", "data:image/png;base64,YQ=="]) expect(await problem({ file }), file).toEqual([422, "file"]);
    expect(await problem({ file: encodeBytes(new Uint8Array(MOST.file_bytes + 1)) })).toEqual([422, "file"]);
    expect(await problem({ file: encodeBytes(new Uint8Array(MOST.file_bytes)) })).toEqual([200, undefined]);
    expect(await problem({ file: "YQ==", type: "image/png\r\nx: y" })).toEqual([422, "type"]);
  });

  it("finds a credential in a file, which its Base64 would hide", async () => {
    const org = `org_${crypto.randomUUID()}`;
    await withMembers(org, ["bot"]);
    await call("owner", "PUT", `${org}/content-store`, { key: KEY });
    const text = `log in with ${["gh", "p_", "a1B".repeat(12)].join("")} there`;
    const among = [0xff, 0x00, ...new TextEncoder().encode(text), 0xfe];
    const utf16 = [...text].flatMap((c) => [c.charCodeAt(0), 0]);
    for (const bytes of [among, utf16]) {
      const r = await call("bot", "POST", `${org}/content`, { file: encodeBytes(Uint8Array.from(bytes)) });
      expect(r).toMatchObject({ status: 422, body: { error: { reason: "contains_secret", problems: [{ path: "file" }] } } });
    }
    expect(await d1Recorder(testEnv.DB).list("content")).toEqual([]);
  });
});
