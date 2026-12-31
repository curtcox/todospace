// The instance's own reports to its operator, by SubEtha's client: sealed here to the operator's key, so that SubEtha
// cannot read them, and sent without a credential. A person's report never comes this way: their browser or terminal sends it.
import { Reporter } from "@todospace/spec/reporter";
import { SERVICE_NAME, audienceOf, type ReportsTo } from "@todospace/spec";
import type { Env } from "../env.ts";
import { providerFetch } from "./http.ts";

/** One fault, as its operator reads it. */
export interface FaultReport {
  code: string;
  reason: string;
  doing: string;
  times: number;
  first: string;
  last: string;
  request: string | null;
}

/** Tell the operator. device: what this instance calls itself to the topic, by which SubEtha counts what it sends. Throws when it was not taken. */
export async function reportFault(env: Env, { to, relay, release }: ReportsTo, device: string, fault: FaultReport): Promise<void> {
  const reporter = new Reporter({
    app: `${SERVICE_NAME} at ${audienceOf(env.PUBLIC_URL)}`,
    version: release,
    topic: to.topic,
    key: to.key,
    relay,
    storage: { getItem: () => device, setItem: () => undefined },
    // Without what only a browser's request has: the runtime refuses it.
    fetch: (input, { method, headers, body, signal } = {}) => providerFetch(env, input instanceof Request ? input.url : input.toString(), { ...(method === undefined ? {} : { method }), ...(headers === undefined ? {} : { headers }), ...(body === undefined ? {} : { body }), ...(signal ? { signal } : {}) }),
  });
  const { code, reason, doing, times, first, last, request } = fault;
  reporter.step("fault", { doing, code, reason, times, first, last });
  reporter.error({ name: "Fault", message: [code, reason].filter((x) => x !== "").join(" ") }, { requestId: request });
  await reporter.send(reporter.build("Sent by the instance itself: nobody wrote this."));
}
