// SubEtha, which carries alerts to people (PLAN §5.10, https://subetha.us/docs). A message is sent and
// asked about with the topic owner's own token, so they pay for it: a trace, the only place that says
// whether someone acknowledged a message, is for the topic's owner alone.
import { CONTENT_TYPE_HEADER, IDEMPOTENCY_HEADER, JSON_MEDIA_TYPE, SERVICE_NAME, SUBETHA_ORIGIN, cut, isRecord, parseJson, type HttpMethod } from "@todospace/spec";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { NOT_REACHED, providerFetch } from "./http.ts";
import type { Messaging, MessageTopic } from "./types.ts";

/** How long to wait for an answer. */
const PATIENCE_MS = 10_000;
/** How much of what SubEtha says is passed on. */
const SAID = 200;
const NOT_FOUND = 404;

export function subethaMessaging(env: Env): Messaging {
  /** What it answered; null for what it does not know. Throws unavailable when the same may work later, and conflict when it is refused. */
  async function call({ token }: MessageTopic, method: HttpMethod, path: string, body?: unknown, key?: string): Promise<Record<string, unknown> | null> {
    const headers = { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { [CONTENT_TYPE_HEADER]: JSON_MEDIA_TYPE }), ...(key === undefined ? {} : { [IDEMPOTENCY_HEADER]: key }) };
    const lost = (why: string) => new ApiError("unavailable", `SubEtha ${why}`, { reason: "messaging_unavailable" });
    let status: number;
    let said: unknown;
    try {
      const res = await providerFetch(env, new URL(path, env.SUBETHA_ORIGIN ?? SUBETHA_ORIGIN).href, { method, headers, signal: AbortSignal.timeout(PATIENCE_MS), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      status = res.status;
      said = parseJson(await res.text());
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw lost(NOT_REACHED);
    }
    if (status >= 200 && status < 300 && isRecord(said)) return said;
    if (status === NOT_FOUND) return null;
    if (status < 400 || status === 429 || status >= 500) throw lost(`could not answer (HTTP ${String(status)})`);
    const why = isRecord(said) && typeof said.message === "string" ? cut(said.message, SAID) : `HTTP ${String(status)}`;
    throw new ApiError("conflict", `SubEtha refused: ${why}`, { reason: "messaging_refused" });
  }
  return {
    async publish(to, { body, ...message }, key) {
      const sent = await call(to, "POST", "/", { ...message, topic: to.topic, message: body }, key);
      if (typeof sent?.id !== "string") throw new ApiError("conflict", "SubEtha has no such topic", { reason: "messaging_refused" });
      return sent.id;
    },
    async asked(to, id) {
      const trace = await call(to, "GET", `/v1/traces/${encodeURIComponent(id)}?${new URLSearchParams({ topic: to.topic }).toString()}`);
      if (trace === null) return "gone";
      const { ack } = trace;
      return isRecord(ack) ? { via: typeof ack.via === "string" ? cut(ack.via, 16) : "http" } : null;
    },
    async acknowledge(to, id) {
      // One it no longer knows has nobody left to tell.
      await call(to, "POST", "/v1/ack", { topic: to.topic, id, via: SERVICE_NAME });
    },
  };
}
