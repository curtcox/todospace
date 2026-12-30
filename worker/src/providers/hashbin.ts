// HashBin, which keeps texts by their 256t CID for anyone to read (PLAN §8.8, https://hashbin.org).
// It is called with an API key of the owner who set it, so their account pays. An upload is bound to
// its CID: bytes that are not what the CID names are refused before anything is charged.
import { CONTENT_TYPE_HEADER, DAY_MS, HASHBIN_ORIGIN, TEXT_MEDIA_TYPE, computeCid, cut, isRecord, parseJson, type HttpMethod } from "@todospace/spec";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { NOT_REACHED, providerFetch } from "./http.ts";
import type { Content } from "./types.ts";

/** How long to wait for an answer. */
const PATIENCE_MS = 20_000;
/** How much of what HashBin says is passed on. */
const SAID = 200;
/** The most one text may cost, in cents, whatever HashBin's prices become: a year of the longest takes well under one. */
const MOST_CENTS = 5;
const MICRODOLLARS_PER_CENT = 10_000;
const TOO_DEAR = 409;
const SHORTEST_MONTH_MS = 28 * DAY_MS;

/** A time as HashBin writes it, in ms; null where there is none. */
function timeOf(value: unknown): number | null {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? null : at;
}

/** What an upload cost. Its cents are rounded up to a whole one, so they are only for a HashBin that says nothing finer. */
function chargedFor({ cost_microdollars, cost_cents }: Record<string, unknown>): number {
  if (typeof cost_microdollars === "number") return Math.round(cost_microdollars);
  return typeof cost_cents === "number" ? Math.round(cost_cents * MICRODOLLARS_PER_CENT) : 0;
}

/** A text of 65 bytes, the shortest that is not free, to try a key with: with nothing allowed for it, HashBin refuses its price after it has looked at the key, and before it charges or keeps anything. */
const TRIED = new TextEncoder().encode("todospace tries this key with a text that it allows no money for.");

export function hashbinContent(env: Env): Content {
  /** What it answered, with its status. Throws unavailable when the same may work later. */
  async function call(path: string, init: RequestInit = {}): Promise<{ status: number; said: Record<string, unknown> }> {
    const lost = (why: string) => new ApiError("unavailable", `HashBin ${why}`, { reason: "content_unavailable" });
    let status: number;
    let said: unknown;
    try {
      const res = await providerFetch(env, new URL(path, env.HASHBIN_ORIGIN ?? HASHBIN_ORIGIN).href, { ...init, signal: AbortSignal.timeout(PATIENCE_MS) });
      status = res.status;
      said = parseJson(await res.text());
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw lost(NOT_REACHED);
    }
    if (!isRecord(said) || status < 200 || (status >= 300 && status < 400) || status === 429 || status >= 500) throw lost(`could not answer (HTTP ${String(status)})`);
    return { status, said };
  }
  const refused = ({ status, said }: { status: number; said: Record<string, unknown> }): ApiError => {
    const why = [said.message, said.error].find((x) => typeof x === "string") ?? `HTTP ${String(status)}`;
    return new ApiError("conflict", `HashBin refused: ${cut(String(why), SAID)}`, { reason: "content_refused" });
  };
  const upload = (key: string, cid: string, bytes: Uint8Array, type: string, keep_months: number, most_cents: number) =>
    call(`/api/content/${cid}/upload?${new URLSearchParams({ retention_months: String(keep_months), max_cost_cents: String(most_cents) }).toString()}`, {
      method: "POST" satisfies HttpMethod,
      headers: { authorization: `ApiKey ${key}`, [CONTENT_TYPE_HEADER]: type },
      body: new Uint8Array(bytes),
    });
  return {
    async tryKey(key) {
      const answer = await upload(key, await computeCid(TRIED), TRIED, TEXT_MEDIA_TYPE, 1, 0);
      if (answer.status !== TOO_DEAR || answer.said.error !== "max_cost_exceeded") throw refused(answer);
    },
    async publish(key, { cid, bytes, type, keep_months, now }) {
      const there = await call(`/api/content/${cid}`);
      // Uploading what is there already would pay to keep it longer. So a call made again costs nothing.
      const already = there.status < 400 && !there.said.deleted_at ? timeOf(there.said.expires_at) : null;
      if (already !== null && already > now + (keep_months - 1) * SHORTEST_MONTH_MS) return { kept_until: already, microdollars: 0 };
      const answer = await upload(key, cid, bytes, type, keep_months, MOST_CENTS);
      const until = timeOf(answer.said.expires_at);
      if (answer.status >= 400 || until === null) throw refused(answer);
      return { kept_until: until, microdollars: chargedFor(answer.said) };
    },
  };
}
