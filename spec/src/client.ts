// A small client for any todospace instance, generated from the operation list: the website, the
// CLI and SDK users call operations by name and get typed errors. Works in browsers, Workers and
// Node 22+. Adapted from cloudmail's spec/src/client.ts (MIT).
import { APPROVAL_RETRY_S, ERRORS, type ErrorCode, type StepUpReason } from "./errors.ts";
import type { Operation } from "./operation.ts";
import { OPERATION_BY_NAME, type InputOf, type OperationName, type ReplyOf } from "./operations.ts";
import { isRecord, defined } from "./schema.ts";
import { CONTENT_TYPE_HEADER, IDEMPOTENCY_HEADER, JSON_MEDIA_TYPE, REQUEST_ID_HEADER, acceptsIdempotencyKey, fillPath, isBodyless, toQuery } from "./wire.ts";

export class TodospaceError extends Error {
  readonly code: ErrorCode | string;
  readonly status: number;
  readonly body: Record<string, unknown>;
  /** Cloudflare's id for the request, if it gave one. */
  readonly requestId: string | null;
  constructor(status: number, body: { error?: { code?: string; message?: string } & Record<string, unknown> }, requestId: string | null = null) {
    super(body.error?.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = body.error?.code ?? ("internal" satisfies ErrorCode);
    this.body = body.error ?? {};
    this.requestId = requestId;
  }
}

/** Whether a call was refused because its lease ended or moved on (PLAN §3.3): there is nothing left to report on. */
export const isLeaseLost = (e: unknown): e is TodospaceError => e instanceof TodospaceError && e.code === ("lease_lost" satisfies ErrorCode);

const stepUpReason = (e: unknown): unknown => (e instanceof TodospaceError && e.code === ("step_up_required" satisfies ErrorCode) ? e.body.reason : undefined);

/** A call waiting for someone's approval (PLAN §7): when to make it again, and where they may approve it, if not where they usually do. */
export interface Approval {
  retry_after_s: number;
  approve_url: string | null;
}

/** The approval a refused call waits for; null for any other refusal. */
export function approvalOf(e: unknown): Approval | null {
  if (!(e instanceof TodospaceError) || stepUpReason(e) !== ("approval_pending" satisfies StepUpReason)) return null;
  const { retry_after_s, approve_url } = e.body;
  return { retry_after_s: typeof retry_after_s === "number" ? retry_after_s : APPROVAL_RETRY_S, approve_url: typeof approve_url === "string" && /^https?:\/\/[\x21-\x7e]+$/.test(approve_url) ? approve_url : null };
}

/** Whether a call was refused until the person signs in again. */
export const mustSignInAgain = (e: unknown): boolean => stepUpReason(e) === ("sign_in_again" satisfies StepUpReason);

/** Whether an HTTP status says that the same may work later. */
export const isPassingStatus = (status: number): boolean => status >= 500 || status === ERRORS.rate_limited.status;

/** Whether a call failed for want of an answer, or of an approval, or because the instance could not serve it now: the same call may work later. */
export const isPassing = (e: unknown): boolean => !(e instanceof TodospaceError) || isPassingStatus(e.status) || approvalOf(e) !== null;

/** What is behind an error: Node's "fetch failed" leaves it to the last of a chain of causes, sometimes one with only a code, for several addresses tried. */
function causeOf(e: Error): string {
  let last = e;
  while (last.cause instanceof Error) last = last.cause;
  const why = last.message || ("code" in last && typeof last.code === "string" ? last.code : "");
  return why === "" || e.message.includes(why) ? "" : `: ${why}`;
}

/** What went wrong, for a person: the message, with the problems the server listed unless it already names them. */
export function explain(e: unknown): string {
  if (!(e instanceof TodospaceError)) return e instanceof Error ? `${e.message}${causeOf(e)}` : String(e);
  const problems: unknown = e.body.problems;
  const listed = Array.isArray(problems) ? problems.filter(isRecord).map((p) => [p.path, p.message].filter((x) => typeof x === "string").join(" ")).join("; ") : "";
  return listed && !e.message.includes(listed) ? `${e.message} (${listed})` : e.message;
}

export interface ClientOptions {
  baseUrl: string;
  /** Extra headers per request (auth). May depend on the method and URL, as DPoP proofs do. */
  headers?: Record<string, string> | ((method: string, url: string) => Promise<Record<string, string>> | Record<string, string>);
  fetch?: typeof fetch;
  credentials?: "omit" | "same-origin" | "include";
  /** How long to wait before each retry of a call that got no answer; [] never retries. */
  retryDelays_ms?: readonly number[];
  /** Make a call that waits for someone's approval again until they have answered, or this long has passed. Left out, it is refused at once. */
  approvals?: { wait_s: number; /** Told once for each call that waits. */ asked?: (approval: Approval) => void };
  /** Told of each refusal, before it is thrown. */
  refused?: (e: TodospaceError) => void;
  /** Told how each call ended, for a problem report: nothing of what it said. */
  ended?: (call: EndedCall) => void;
}

/** How a call ended. path is the operation's, with its parameters' names and not what was given. No status: there was no answer. */
export interface EndedCall {
  method: string;
  path: string;
  status?: number;
  code?: string;
  /** Cloudflare's id for the request, where a page may read it. */
  requestId: string | null;
}

/** How long to wait before each retry of a call that got no answer, unless told. */
export const RETRY_DELAYS_MS = [250, 1000];
/** Answers from something between the client and the instance, or an instance that cannot serve now. */
export const NO_ANSWER = [502, 503, 504];

export interface CallOptions {
  dryRun?: boolean;
  /** One key for several calls of the same write. Left out, each call of a write makes its own. */
  idempotencyKey?: string;
}

/** The HTTP request for one operation call. */
export function requestFor(op: Operation, input: Record<string, unknown>, baseUrl: string, opts: CallOptions = {}): { method: string; url: string; body?: string } {
  const { path, rest } = fillPath(op.path, input);
  const url = new URL(path.replace(/^\//, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const bodyless = isBodyless(op);
  if (bodyless) toQuery(rest, url.searchParams);
  if (opts.dryRun) toQuery({ dry_run: true }, url.searchParams);
  return { method: op.method, url: url.toString(), ...(bodyless ? {} : { body: JSON.stringify(rest) }) };
}

/** An answer that arrived whole. */
interface Answer {
  status: number;
  ok: boolean;
  type: string;
  text: string;
  requestId: string | null;
}

/** The first answer, trying again after each delay when there is none, or only part of one; then whatever the last try gave. */
async function answered(once: () => Promise<Answer>, delays: readonly number[]): Promise<Answer> {
  for (const ms of delays) {
    const res = await once().catch(() => null);
    if (res !== null && !NO_ANSWER.includes(res.status)) return res;
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
  return once();
}

export function createClient(opts: ClientOptions) {
  const f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const delays = opts.retryDelays_ms ?? RETRY_DELAYS_MS;
  /**
   * Call an operation known only at run time (the CLI's): its input is checked by the server, and
   * its reply is unknown. A call that gets no answer is sent again. That is safe: a write carries
   * the same Idempotency-Key each time, unless doing it twice is the same as once (repeatable).
   */
  async function send(op: Operation, input: Record<string, unknown>, extra: CallOptions = {}): Promise<unknown> {
    const key = extra.idempotencyKey ?? (acceptsIdempotencyKey(op) && op.repeatable !== true && extra.dryRun !== true ? crypto.randomUUID() : undefined);
    const until = Date.now() + (opts.approvals?.wait_s ?? 0) * 1000;
    let told = false;
    for (;;) {
      try {
        return await sendOnce(op, input, extra, key);
      } catch (e) {
        const approval = approvalOf(e);
        if (approval === null || opts.approvals === undefined || Date.now() + approval.retry_after_s * 1000 > until) {
          if (e instanceof TodospaceError) opts.refused?.(e);
          throw e;
        }
        if (!told) opts.approvals.asked?.(approval);
        told = true;
        await new Promise((resolve) => setTimeout(resolve, approval.retry_after_s * 1000));
      }
    }
  }
  async function sendOnce(op: Operation, input: Record<string, unknown>, extra: CallOptions, key: string | undefined): Promise<unknown> {
    const req = requestFor(op, input, opts.baseUrl, extra);
    const once = async (): Promise<Answer> => {
      // Asked for each time: a DPoP proof is good for one request.
      const auth = typeof opts.headers === "function" ? await opts.headers(req.method, req.url) : (opts.headers ?? {});
      const res = await f(req.url, {
        method: req.method,
        headers: {
          ...(req.body ? { [CONTENT_TYPE_HEADER]: JSON_MEDIA_TYPE } : {}),
          ...defined({ [IDEMPOTENCY_HEADER]: key }),
          ...auth,
        },
        ...(req.body ? { body: req.body } : {}),
        ...(opts.credentials ? { credentials: opts.credentials } : {}),
      });
      return { status: res.status, ok: res.ok, type: res.headers.get(CONTENT_TYPE_HEADER) ?? "", text: await res.text(), requestId: res.headers.get(REQUEST_ID_HEADER) };
    };
    const how = { method: op.method, path: op.path };
    const res = await answered(once, delays).catch((e: unknown) => {
      opts.ended?.({ ...how, requestId: null });
      throw e;
    });
    const { type } = res;
    const ended = (code?: string) => opts.ended?.({ ...how, status: res.status, requestId: res.requestId, ...(code === undefined ? {} : { code }) });
    if (!type.includes(JSON_MEDIA_TYPE)) {
      ended();
      throw new TodospaceError(res.status, { error: { code: (res.ok ? "internal" : "unavailable") satisfies ErrorCode, message: `expected JSON, got ${type || "no content type"} (HTTP ${res.status})` } });
    }
    const body: unknown = JSON.parse(res.text);
    const error = isRecord(body) && isRecord(body.error) ? body.error : {};
    ended(typeof error.code === "string" ? error.code : undefined);
    if (!res.ok) throw new TodospaceError(res.status, { error }, res.requestId);
    return body;
  }
  return {
    send,
    /** Call an operation by name: its input and reply types come from the operation list (spec/src/replies.ts). */
    async call<N extends OperationName>(name: N, input: InputOf<N>, extra: CallOptions = {}): Promise<ReplyOf<N>> {
      const op = OPERATION_BY_NAME.get(name);
      if (!op) throw new Error(`unknown operation ${name}`);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the server's reply, as the Worker's handler for this operation is typed (and its runner checked) to answer
      return (await send(op, input, extra)) as ReplyOf<N>;
    },
  };
}

export type TodospaceClient = ReturnType<typeof createClient>;
