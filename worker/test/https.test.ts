// Plain HTTP on an instance whose address is https: worker/src/https.ts.
import { SELF, createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";

const HSTS = "strict-transport-security";
const plain = (path: string, init: RequestInit = {}, over: Partial<Env> = {}) =>
  app.fetch(new Request(`http://todospace.test${path}`, { redirect: "manual", ...init }), { ...(env as unknown as Env), ...over }, createExecutionContext());

describe("over plain HTTP", () => {
  it.each(["/", "/o/org_1?tab=done&x=%2F", "/health", "/v1/prices", "/v1/no-such", "//evil.example/x"])("sends %s to the same address over HTTPS", async (path) => {
    for (const method of ["GET", "HEAD"]) {
      const res = await plain(path, { method });
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(`https://todospace.test${path}`);
      // Browsers ignore it here, where anyone could have written it.
      expect(res.headers.get(HSTS)).toBeNull();
    }
  });

  it.each([
    ["a bearer token", "/v1/me", { headers: { authorization: "Bearer x" } }],
    ["a DPoP proof", "/v1/me", { headers: { dpop: "x" } }],
    ["a change", "/v1/organizations", { method: "POST", body: "{}" }],
    ["an MCP call", "/mcp", { method: "POST", body: "{}" }],
  ])("refuses %s rather than redirecting it", async (_what, path, init) => {
    const res = await plain(path, init);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toMatchObject({ error: { code: "bad_request", reason: "plain_http" } });
  });

  it("is answered where the instance's own address is http, as in local mode", async () => {
    const res = await plain("/health", {}, { PUBLIC_URL: "http://todospace.test" });
    expect(res.status).toBe(200);
    expect(res.headers.get(HSTS)).toBeNull();
  });
});

describe("over HTTPS", () => {
  it.each(["/", "/health", "/v1/no-such"])("%s asks the browser to always come so, for this host only", async (path) => {
    expect((await SELF.fetch(`https://todospace.test${path}`)).headers.get(HSTS)).toBe("max-age=31536000");
  });

  it("refuses to change a page", async () => {
    const res = await SELF.fetch("https://todospace.test/settings", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });
});
