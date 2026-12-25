// Sleeping until SubEtha says there is work (spec/src/wake.ts), against a stand-in for its streams.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASK_LIMITS } from "../src/tasks.ts";
import { listenAt } from "../src/wake.ts";

const WAKE = { topic: "@ana/work", tag: "w_1", since: 100, recheck_s: 600 };
const line = (said: object) => `${JSON.stringify(said)}\n`;
const OPEN = line({ event: "open" });
const WOKEN = line({ event: "message", id: "1", tags: ["w_0", "w_1"] });

/** Streams of these pieces, each left open unless it says it ends; or a status. */
function streams(...answers: (number | { pieces: string[]; ends?: boolean })[]) {
  const asked: { url: string; authorization: string | null }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (typeof answer === "number") return new Response("no", { status: answer });
    const body = new ReadableStream<Uint8Array>({
      start(to) {
        for (const p of answer.pieces) to.enqueue(new TextEncoder().encode(p));
        if (answer.ends) to.close();
        init?.signal?.addEventListener("abort", () => to.error(new Error("aborted")));
      },
    });
    return new Response(body);
  };
  return { asked, fetch: fetch as typeof globalThis.fetch };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe("listening at a topic", () => {
  it("ends when the message with the tag comes, however it is cut up", async () => {
    const { asked, fetch } = streams({ pieces: [OPEN, "\n", line({ event: "keepalive" }), line({ tags: ["w_2"] }), WOKEN.slice(0, 20), WOKEN.slice(20)] });
    await listenAt({ token: "se_1", fetch })(WAKE);
    expect(asked).toEqual([{ url: "https://subetha.us/@ana/work/json?tags_any=w_1&since=100", authorization: "Bearer se_1" }]);
  });

  it("listens again when a stream ends, or SubEtha is away", async () => {
    const { asked, fetch } = streams({ pieces: [OPEN], ends: true }, 503, { pieces: [WOKEN] });
    const slept = listenAt({ token: "se_1", origin: "https://subetha.example.com", fetch })(WAKE);
    await vi.advanceTimersByTimeAsync(2 * ASK_LIMITS.retry_after_s * 1000);
    await slept;
    expect(asked.length).toBe(3);
  });

  it("ends when its time is up, and when stopped", async () => {
    const { fetch } = streams({ pieces: [OPEN] });
    const slept = listenAt({ token: "se_1", fetch })(WAKE);
    await vi.advanceTimersByTimeAsync(WAKE.recheck_s * 1000);
    await slept;
    const stop = new AbortController();
    const stopped = listenAt({ token: "se_1", fetch })(WAKE, stop.signal);
    await vi.advanceTimersByTimeAsync(10);
    stop.abort();
    await stopped;
  });

  it("throws when the token may not listen", async () => {
    await expect(listenAt({ token: "se_1", fetch: streams(403).fetch })(WAKE)).rejects.toThrow("HTTP 403");
  });
});
