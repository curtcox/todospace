// subscriptions/listen (PLAN §8.3): a stream that says when resources change. It waits for
// something to happen in each organization (worker/src/ops/waiting.ts); then each resource is read again, as the
// caller, and announced if it differs. So a change is noticed whatever caused it, and someone
// removed from the organization, or whose credential was revoked, hears nothing more.
import { HOUR_MS, MCP_META, PRICE_UNITS, ORGANIZATION_FIELD, isRecord, resourceAt, type RpcId } from "@todospace/spec";
import { LOOK_MS, newWaiter, type Watch } from "../ops/waiting.ts";
import { RpcError, resultMessage, type Exchange } from "./protocol.ts";
import { pause, type Stream } from "./stream.ts";

/** How many resources one stream may watch, and how long it lasts before the client opens another. */
const LISTEN_LIMITS = { resources: 50, max_ms: HOUR_MS } as const;
/** How long to wait for a change before reading again, which finds out who may no longer. */
const HELD_MS = PRICE_UNITS.waiting_s * 1000;

export interface Watching {
  /** Read a resource as the caller; null when they may not, or it is not there. */
  read: (uri: string) => Promise<string | null>;
  /** The organization's latest change, waiting for one; null when the caller has too many streams waiting there, or the wait is not paid for. */
  changes: (organization: string, watch: Watch) => Promise<number | null>;
}

const notification = (id: RpcId, method: string, params: Record<string, unknown>) => ({ jsonrpc: "2.0", method, params: { ...params, _meta: { [MCP_META.subscriptionId]: id } } });

/** The resources a request asks to hear about, by organization; those that are not ours are left out. */
function wanted(params: Record<string, unknown>): Map<string, string[]> {
  const filter = params.notifications;
  if (!isRecord(filter)) throw new RpcError("invalid_params", "notifications must say what to listen for");
  const uris: unknown = filter.resourceSubscriptions ?? [];
  if (!Array.isArray(uris) || !uris.every((u): u is string => typeof u === "string")) throw new RpcError("invalid_params", "resourceSubscriptions must be a list of URIs");
  const unique = [...new Set(uris)];
  if (unique.length > LISTEN_LIMITS.resources) throw new RpcError("invalid_params", `listen for at most ${String(LISTEN_LIMITS.resources)} resources on one stream`);
  const by = new Map<string, string[]>();
  for (const uri of unique) {
    const organization = resourceAt(uri)?.input[ORGANIZATION_FIELD];
    if (organization !== undefined) by.set(organization, [...(by.get(organization) ?? []), uri]);
  }
  return by;
}

/** Check a listen request, and answer what its stream does. */
export function listen(x: Exchange, params: Record<string, unknown>, w: Watching): (stream: Stream) => Promise<void> {
  const organizations = wanted(params);
  return async ({ send, gone }) => {
    const until = Date.now() + LISTEN_LIMITS.max_ms;
    // One stream looks as often however many organizations it is about: a request may ask only so much.
    const watch = { waiter: newWaiter(), apart_ms: LOOK_MS * Math.max(1, organizations.size), gone };
    // Where each organization stands before its resources are first read, so no change falls between.
    const watched = await Promise.all(
      [...organizations].map(async ([organization, uris]) => {
        const seen = new Map<string, string>();
        // A read is refused for someone who is no member, so nothing is asked of the object before one succeeds.
        for (const uri of uris) {
          const text = await w.read(uri);
          if (text !== null) seen.set(uri, text);
        }
        if (seen.size === 0) return { organization, seen, at: 0 };
        const at = await w.changes(organization, { ...watch, since: 0, wait_ms: 0 });
        if (at === null) return { organization, seen: new Map<string, string>(), at: 0 };
        for (const uri of seen.keys()) {
          const text = await w.read(uri);
          if (text === null) seen.delete(uri);
          else seen.set(uri, text);
        }
        return { organization, seen, at };
      }),
    );
    await send(notification(x.id, "notifications/subscriptions/acknowledged", { notifications: organizations.size > 0 ? { resourceSubscriptions: watched.flatMap((o) => [...o.seen.keys()]) } : {} }));
    await Promise.all(
      watched.map(async (o) => {
        while (o.seen.size > 0 && !gone.aborted && Date.now() < until) {
          const at = await w.changes(o.organization, { ...watch, since: o.at, wait_ms: Math.min(HELD_MS, until - Date.now()) });
          if (at === null) return;
          o.at = at;
          for (const [uri, before] of o.seen) {
            const text = await w.read(uri);
            if (text === null) o.seen.delete(uri);
            else if (text !== before) {
              o.seen.set(uri, text);
              await send(notification(x.id, "notifications/resources/updated", { uri }));
            }
          }
          await pause(LOOK_MS, gone);
        }
      }),
    );
    // Nothing is left to say, or the time is up: a clean end, after which the client may listen again.
    await send(resultMessage(x, { _meta: { [MCP_META.subscriptionId]: x.id } }));
  };
}
