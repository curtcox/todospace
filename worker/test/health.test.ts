import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("health", () => {
  it("answers", async () => {
    const res = await SELF.fetch("https://todospace.test/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, environment: "test" });
  });
});
