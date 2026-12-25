// Sleeping until there is work (PLAN §8.6): listening at the SubEtha topic that ask_for_work names in
// `wake` for the message with this worker's tag, in place of asking again and again.
import { isPassingStatus } from "./client.ts";
import { parseJson } from "./jsonc.ts";
import { SUBETHA_ORIGIN } from "./providers.ts";
import type { WakeUp } from "./replies.ts";
import { isRecord } from "./schema.ts";
import { ASK_LIMITS } from "./tasks.ts";
import { pause } from "./time.ts";

/** Sleep until woken, the time is up, or stopped. Throws when it cannot listen, and will not be able to. */
export type Sleep = (wake: WakeUp, stop?: AbortSignal) => Promise<void>;

export interface ListenOptions {
  /** A SubEtha token with the scope subscribe on the topic: from the topic's owner, for workers. It goes to SubEtha only. */
  token: string;
  /** Another SubEtha than subetha.us. It is for you to say, not for the instance: your token goes there. */
  origin?: string;
  fetch?: typeof globalThis.fetch;
}

/** Whether a line of a topic's stream is the message a worker sleeps until. */
function wakes(line: string, tag: string): boolean {
  const said = parseJson(line);
  return isRecord(said) && Array.isArray(said.tags) && said.tags.includes(tag);
}

/** A way to sleep, for worker(): a stream from SubEtha, taken up again when it ends. */
export function listenAt({ token, origin = SUBETHA_ORIGIN, fetch = globalThis.fetch }: ListenOptions): Sleep {
  return async ({ topic, tag, since, recheck_s }, stop) => {
    const over = new AbortController();
    const end = () => {
      over.abort();
    };
    const timer = setTimeout(end, recheck_s * 1000);
    stop?.addEventListener("abort", end);
    if (stop?.aborted) end();
    const query = new URLSearchParams({ tags_any: tag, since: String(since) }).toString();
    try {
      while (!over.signal.aborted) {
        const woken = await hear(() => fetch(`${origin}/${topic}/json?${query}`, { headers: { authorization: `Bearer ${token}` }, signal: over.signal }), tag, over.signal);
        if (woken) return;
        // It ended or never began: since has it told again of what was sent meanwhile.
        await pause(ASK_LIMITS.retry_after_s * 1000, over.signal);
      }
    } finally {
      clearTimeout(timer);
      stop?.removeEventListener("abort", end);
      over.abort();
    }
  };
}

/** Read one stream until it has the message, or ends. */
async function hear(open: () => Promise<Response>, tag: string, over: AbortSignal): Promise<boolean> {
  let res: Response;
  try {
    res = await open();
  } catch {
    return false;
  }
  if (!res.ok && !isPassingStatus(res.status)) throw new Error(`SubEtha does not let this worker listen: HTTP ${String(res.status)}`);
  if (!res.ok || res.body === null) return false;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || over.aborted) return false;
      const lines = (rest + value).split("\n");
      rest = lines.pop() ?? "";
      if (lines.some((line) => line.trim() !== "" && wakes(line, tag))) return true;
    }
  } catch {
    return false;
  } finally {
    // Whatever is left of the stream is of no use. That it cannot be ended does not matter.
    void reader.cancel().catch(() => undefined);
  }
}
