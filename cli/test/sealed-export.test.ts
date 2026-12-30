// An export published encrypted, and read back with its key file alone: `todospace export --publish`
// and `--read`, against a stand-in instance and a stand-in place that anyone can fetch from.
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { computeCid, contentUrl, decodeBytes, emptyPage, encodeBytes } from "@todospace/spec";
import { main } from "../src/cli.ts";
import { openExport, sealExport, type ExportKey } from "../src/sealed-export.ts";

const ORG = "org_test";
const SECRET = "Plant the walled garden";
const AT = "2026-12-24T00:00:00.000Z";
const PAGE = { ...emptyPage(AT), organization: { id: ORG, name: SECRET, visibility: "private", created_by: "a", created_at: AT, payer: null } };
const newFile = (name: string) => join(mkdtempSync(join(tmpdir(), "todospace-sealed-")), name);
const refusal = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

/** An instance whose content store works for so many calls, and everything that was sent to it. */
function world(works = Infinity) {
  const kept = new Map<string, Uint8Array<ArrayBuffer>>();
  const sent: string[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : "";
    sent.push(`${url}\n${JSON.stringify([...new Headers(init?.headers)])}\n${body}`);
    if (kept.has(url)) return new Response(kept.get(url));
    if (url.includes("/export")) return Response.json(PAGE);
    if (!url.endsWith("/content")) return refusal(404, "not_found", "nothing there");
    if (kept.size >= works) return refusal(409, "conflict", "nothing can be published until an owner sets a HashBin key");
    const { file } = JSON.parse(body) as { file: string };
    const bytes = new Uint8Array(decodeBytes(file) ?? []);
    const cid = await computeCid(bytes);
    kept.set(contentUrl(cid), bytes);
    return Response.json({ ref: `t256:${cid}`, url: contentUrl(cid), bytes: bytes.length, kept_until: "2027-12-24T00:00:00.000Z", microdollars: 465 });
  };
  return { kept, sent, fetch };
}

const SIGNED_IN = { TODOSPACE_URL: "https://todospace.test", TODOSPACE_AS: "ana", TODOSPACE_ORG: ORG };
async function cli(args: string[], fetch: typeof globalThis.fetch, env: Record<string, string> = SIGNED_IN) {
  const [out, err]: [string[], string[]] = [[], []];
  const code = await main(["export", ...args], { out: (l) => out.push(l), err: (l) => err.push(l), env, fetch });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("todospace export --publish", () => {
  it("publishes what only the key file opens, with no account", async () => {
    const { fetch, sent, kept } = world();
    const keyFile = newFile("garden.key");
    const r = await cli(["--publish", keyFile], fetch);
    expect(r).toMatchObject({ code: 0, err: expect.stringContaining("Published, until 2027-12-24T00:00:00.000Z, for 465 micro-dollars.") });
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    const key = JSON.parse(readFileSync(keyFile, "utf8")) as ExportKey;
    expect(key.link).toBe(r.out);
    // The key is shown nowhere.
    expect(r.out + r.err).not.toContain(key.key);

    expect(await cli(["--read", keyFile], fetch, {})).toEqual({ code: 0, out: (await cli([], fetch)).out, err: "" });
    const file = newFile("garden.json");
    expect(await cli(["--read", keyFile, file], fetch, {})).toMatchObject({ code: 0 });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ organization: { name: SECRET } });
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // Nothing sent has a word of it, or the key, in any form it could be read in.
    const objects = [...kept.values()];
    expect(objects).toHaveLength(1);
    const all = [...sent, ...objects.map((o) => Buffer.from(o).toString("latin1"))].join("\n");
    for (const hidden of [SECRET, encodeBytes(new TextEncoder().encode(SECRET)).slice(0, 24), key.key, "created_by", "todospace-export\""]) expect(all, hidden).not.toContain(hidden);
    // Not even only packed: a gzip starts with these bytes.
    for (const o of objects) {
      expect(Buffer.from(o).includes(Buffer.from([0x1f, 0x8b, 0x08, 0x00]))).toBe(false);
      expect(() => gunzipSync(o)).toThrow();
    }
  });

  it("makes another key each time, and never writes over one", async () => {
    const { fetch, sent } = world();
    const [one, two] = [newFile("one.key"), newFile("two.key")];
    await cli(["--publish", one], fetch);
    await cli(["--publish", two], fetch);
    const before = readFileSync(one, "utf8");
    expect(before).not.toBe(readFileSync(two, "utf8"));
    const calls = sent.length;
    expect(await cli(["--publish", one], fetch)).toMatchObject({ code: 2, err: expect.stringContaining("there already") });
    expect([readFileSync(one, "utf8"), sent.length]).toEqual([before, calls]);
  });

  it("leaves no key for what was not published", async () => {
    const keyFile = newFile("garden.key");
    expect(await cli(["--publish", keyFile], world(0).fetch)).toMatchObject({ code: 1, out: "", err: expect.stringContaining("until an owner sets a HashBin key") });
    expect(existsSync(keyFile)).toBe(false);
  });

  it("refuses flags that do not go together", async () => {
    const { fetch, sent } = world();
    for (const args of [["copy.json", "--publish", "k"], ["--read", "k", "--publish", "l"], ["--publish"]]) expect((await cli(args, fetch)).code, args.join(" ")).not.toBe(0);
    expect(sent).toEqual([]);
  });
});

describe("a published export", () => {
  /** Published in pieces of this many bytes at most. */
  async function inPieces() {
    // Random, so that it does not pack.
    const text = Array.from({ length: 200 }, () => crypto.randomUUID()).join("\n");
    const { objects, key } = await sealExport(text, 1000);
    const kept = new Map<string, Uint8Array>();
    for (const o of objects) kept.set(contentUrl(await computeCid(o)), o);
    const get = async (url: string | URL | Request) => new Response(new Uint8Array(kept.get(String(url)) ?? []), { status: kept.has(String(url)) ? 200 : 404 });
    return { text, objects, key, kept, get };
  }

  it("goes in pieces when it is large, and comes back whole", async () => {
    const { text, objects, key, get } = await inPieces();
    expect(objects.length).toBeGreaterThan(4);
    expect(Math.max(...objects.map((o) => o.length))).toBeLessThanOrEqual(1000);
    expect(await openExport(key, get)).toBe(text);
  });

  it("is not opened with another key, or when something else was answered, or a piece is gone", async () => {
    const { key, kept, get, objects } = await inPieces();
    const other = await sealExport("other");
    await expect(openExport({ ...key, key: other.key.key }, get)).rejects.toThrow("the key does not open it");
    await expect(openExport({ ...key, key: "AAAA" }, get)).rejects.toThrow("not 32 bytes");
    // A piece is not taken for a whole export.
    await expect(openExport({ ...key, link: await computeCid(objects[0]!) }, get)).rejects.toThrow("not an export published by this command");
    const [url] = [...kept.keys()];
    kept.set(url!, new Uint8Array(1000));
    await expect(openExport(key, get)).rejects.toThrow("something other than what the link names");
    kept.delete(url!);
    await expect(openExport(key, get)).rejects.toThrow("past the time it was paid for");
  });

  it("says so when the file is no key", async () => {
    const file = newFile("odd.key");
    writeFileSync(file, '{"format":"x"}');
    expect(await cli(["--read", file], world().fetch, {})).toMatchObject({ code: 1, err: expect.stringContaining("not the key of a published export") });
  });
});
