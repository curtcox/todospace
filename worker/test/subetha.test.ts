// The adapter to SubEtha (worker/src/providers/subetha.ts), against a small one (subetha.ts), and
// the tokens kept for it (worker/src/sealed.ts).
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { subethaMessaging } from "../src/providers/subetha.ts";
import { seal, unseal } from "../src/sealed.ts";
import { TOKEN, TOPIC, fakeSubetha } from "./subetha.ts";

const testEnv = env as unknown as Env;
const production: Env = { ...testEnv, ENVIRONMENT: "production" };
const to = { topic: TOPIC, token: TOKEN };
const message = { title: "Late", body: "Alert alr_1", priority: 5, tags: ["critical"], click: "https://todospace.test/manage", expires: 2_000_000_000 } as const;

describe("the SubEtha adapter", () => {
  const { subetha, fetch } = fakeSubetha();
  const messaging = subethaMessaging(production);
  beforeEach(() => {
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    subetha.down = subetha.broke = false;
  });

  it("sends a message once for each key, and hears who acknowledged it", async () => {
    const id = await messaging.publish(to, message, "k1");
    expect(await messaging.publish(to, message, "k1")).toBe(id);
    expect(subetha.sent.map((m) => m.body)).toEqual([{ topic: TOPIC, title: "Late", message: "Alert alr_1", priority: 5, tags: ["critical"], click: message.click, expires: message.expires }]);
    expect(await messaging.asked(to, id)).toBeNull();
    subetha.sent[0]!.ack = { time: 1, via: "sms" };
    expect(await messaging.asked(to, id)).toEqual({ via: "sms" });
    // The first to acknowledge it counts.
    await messaging.acknowledge(to, id);
    expect(subetha.sent[0]!.ack.via).toBe("sms");
    expect(new Set(subetha.calls)).toEqual(new Set(["POST https://subetha.us/", `GET https://subetha.us/v1/traces/${id}`, "POST https://subetha.us/v1/ack"]));
  });

  it("takes a message SubEtha no longer has for gone", async () => {
    expect(await messaging.asked(to, "01OLD")).toBe("gone");
    await expect(messaging.acknowledge(to, "01OLD")).resolves.toBeUndefined();
  });

  it("tells what may work later from what is refused, and says why without the token", async () => {
    subetha.down = true;
    await expect(messaging.publish(to, message, "k2")).rejects.toMatchObject({ code: "unavailable", detail: { reason: "messaging_unavailable" } });
    vi.stubGlobal("fetch", async () => {
      await Promise.resolve();
      throw new TypeError(`no route, with ${TOKEN}`);
    });
    await expect(messaging.publish(to, message, "k2")).rejects.toMatchObject({ message: "SubEtha could not be reached" });
    vi.stubGlobal("fetch", fetch);
    subetha.down = false;
    subetha.broke = true;
    await expect(messaging.publish(to, message, "k2")).rejects.toMatchObject({ code: "conflict", message: "SubEtha refused: Top up to publish" });
    subetha.broke = false;
    await expect(messaging.publish({ ...to, token: "se_other" }, message, "k2")).rejects.toMatchObject({ code: "conflict", message: expect.not.stringContaining("se_other") as string });
  });
});

describe("a sealed token", () => {
  it("opens for its organization and key alone, and is never the same twice", async () => {
    const keyed: Env = { ...production, SEALING_KEY: "one" };
    const sealed = await seal(keyed, "org_1", TOKEN);
    expect(atob(sealed)).not.toContain(TOKEN);
    expect(await seal(keyed, "org_1", TOKEN)).not.toBe(sealed);
    expect(await unseal(keyed, "org_1", sealed)).toBe(TOKEN);
    await expect(unseal(keyed, "org_2", sealed)).rejects.toMatchObject({ detail: { reason: "sealed_with_another_key" } });
    await expect(unseal({ ...keyed, SEALING_KEY: "two" }, "org_1", sealed)).rejects.toMatchObject({ detail: { reason: "sealed_with_another_key" } });
  });

  it("is not made without a key, outside local mode", async () => {
    await expect(seal(production, "org_1", TOKEN)).rejects.toMatchObject({ detail: { reason: "no_sealing_key" } });
  });
});
