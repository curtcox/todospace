// Answers sent as they happen (PLAN §8.3): a Server-Sent Events stream carrying one request's
// notifications and then its response. Closing it cancels the request.
import { CONTENT_TYPE_HEADER, EVENT_STREAM_MEDIA_TYPE } from "@todospace/spec";
import { NOT_CACHED } from "../respond.ts";

const encoder = new TextEncoder();

/**
 * How often a stream writes a comment. That keeps anything between from closing a quiet one, and it
 * is the only way to notice that a client has gone: until something is written, nothing says so.
 */
const BEAT_MS = 5000;
/** The first write after a client leaves still succeeds; one this long after it does not (measured with wrangler dev). */
const NOTICE_MS = 50;

export interface Stream {
  send: (message: unknown) => Promise<void>;
  /** Whether the client is still there, asked by writing to it. */
  present: () => Promise<boolean>;
  /** Aborted once the client has gone. */
  gone: AbortSignal;
}

/** Whether a client takes a stream for an answer. */
export const takesStream = (req: Request): boolean => (req.headers.get("accept") ?? "").includes(EVENT_STREAM_MEDIA_TYPE);

/**
 * Answer with a stream that work writes to and that ends with it. The work outlives the client by
 * waitUntil, so it can put right what a client that left will not.
 */
export function streamed(waitUntil: (work: Promise<unknown>) => void, work: (stream: Stream) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const gone = new AbortController();
  writer.closed.catch(() => gone.abort());
  const write = async (text: string): Promise<void> => {
    if (gone.signal.aborted) return;
    try {
      await writer.write(encoder.encode(text));
    } catch {
      gone.abort();
    }
  };
  const beat = () => write(":\n\n");
  const present = async () => {
    for (let i = 0; i < 2; i++) {
      await beat();
      await pause(NOTICE_MS, gone.signal);
    }
    return !gone.signal.aborted;
  };
  const beating = setInterval(() => void beat(), BEAT_MS);
  const run = async () => {
    try {
      await work({ send: (message) => write(`event: message\ndata: ${JSON.stringify(message)}\n\n`), present, gone: gone.signal });
    } finally {
      clearInterval(beating);
      await writer.close().catch(() => undefined);
    }
  };
  waitUntil(run());
  return new Response(readable, { headers: { [CONTENT_TYPE_HEADER]: EVENT_STREAM_MEDIA_TYPE, ...NOT_CACHED, "x-accel-buffering": "no" } });
}

/** Wait, or stop waiting when the signal says so. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
