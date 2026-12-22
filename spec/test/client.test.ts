// The client's retries: a call that gets no answer is sent again, a write with the same key.
import { describe, expect, it } from "vitest";
import { IDEMPOTENCY_HEADER, createClient } from "../src/index.ts";

type Answer = "dropped" | "cut short" | number;

/** A client whose server gives these answers in turn (the last one from then on), and the keys it was sent. */
function client(...answers: Answer[]) {
  const keys: (string | null)[] = [];
  const c = createClient({
    baseUrl: "https://todospace.test",
    retryDelays_ms: [0, 0],
    fetch: async (_url, init) => {
      keys.push(new Headers(init?.headers).get(IDEMPOTENCY_HEADER));
      const a = answers[Math.min(keys.length, answers.length) - 1] ?? 200;
      if (a === "dropped") throw new TypeError("fetch failed");
      if (a === "cut short") {
        let sent = false;
        const part = () => (sent ? Promise.reject(new TypeError("terminated")) : ((sent = true), Promise.resolve(new TextEncoder().encode('{"ok":'))));
        return new Response(new ReadableStream({ pull: async (c) => part().then((p) => c.enqueue(p), (e: unknown) => c.error(e)) }), { headers: { "content-type": "application/json" } });
      }
      const body = a === 200 ? { ok: true } : { error: { code: a === 503 ? "unavailable" : "conflict", message: "no" } };
      return new Response(JSON.stringify(body), { status: a, headers: { "content-type": "application/json" } });
    },
  });
  return { c, keys };
}

describe("the client", () => {
  it("sends a write again with the same key when it gets no answer, and a new key for each call", async () => {
    const { c, keys } = client("dropped", 503, 200);
    expect(await c.call("create_organization", { name: "Acme" })).toEqual({ ok: true });
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    await c.call("create_organization", { name: "Acme" });
    expect(keys[3]).not.toBe(keys[0]);
    await c.call("create_organization", { name: "Acme" }, { idempotencyKey: "mine" });
    expect(keys[4]).toBe("mine");
  });

  it("asks again when an answer breaks off, with the same key", async () => {
    const { c, keys } = client("cut short", 200);
    expect(await c.call("create_organization", { name: "Acme" })).toEqual({ ok: true });
    expect(keys).toEqual([keys[0], keys[0]]);
    await expect(client("cut short").c.call("whoami", {})).rejects.toThrow("terminated");
  });

  it("gives up after its retries, with the last failure", async () => {
    const dropped = client("dropped");
    await expect(dropped.c.call("whoami", {})).rejects.toThrow("fetch failed");
    expect(dropped.keys).toHaveLength(3);
    await expect(client(503).c.call("whoami", {})).rejects.toMatchObject({ status: 503, code: "unavailable" });
  });

  it("does not repeat a refusal, and sends no key where none is needed", async () => {
    const refused = client(409);
    await expect(refused.c.call("create_organization", { name: "Acme" })).rejects.toMatchObject({ code: "conflict" });
    expect(refused.keys).toHaveLength(1);
    const { c, keys } = client(200);
    await c.call("whoami", {});
    await c.call("heartbeat", { organization: "org_a", lease: "ls_a", fence: 1 });
    await c.call("report_needed", { organization: "org_a", tasks: [{ title: "T" }] }, { dryRun: true });
    expect(keys).toEqual([null, null, null]);
  });
});
