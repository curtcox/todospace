// A small client for any todospace instance, generated from the operation list: the website, the
// CLI and SDK users call operations by name and get typed errors. Works in browsers, Workers and
// Node 22+. Adapted from cloudmail's spec/src/client.ts (MIT).
import type { ErrorCode } from "./errors.ts";
import { OPERATION_BY_NAME, isBodyless, type Operation, type OperationName } from "./operations.ts";

export class TodospaceError extends Error {
  readonly code: ErrorCode | string;
  readonly status: number;
  readonly body: Record<string, unknown>;
  constructor(status: number, body: { error?: { code?: string; message?: string } & Record<string, unknown> }) {
    super(body.error?.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = body.error?.code ?? "internal";
    this.body = body.error ?? {};
  }
}

export interface ClientOptions {
  baseUrl: string;
  /** Extra headers per request (auth). May depend on the method and URL, as DPoP proofs do. */
  headers?: Record<string, string> | ((method: string, url: string) => Promise<Record<string, string>> | Record<string, string>);
  fetch?: typeof fetch;
  credentials?: "omit" | "same-origin" | "include";
}

export interface CallOptions {
  dryRun?: boolean;
  idempotencyKey?: string;
}

/** The HTTP request for one operation call. */
export function requestFor(op: Operation, input: Record<string, unknown>, baseUrl: string, opts: CallOptions = {}): { method: string; url: string; body?: string } {
  const rest = { ...input };
  const path = op.path.replace(/\{(\w+)\}/g, (_m, k: string) => {
    const v = rest[k];
    delete rest[k];
    return encodeURIComponent(String(v));
  });
  const url = new URL(path.replace(/^\//, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const bodyless = isBodyless(op);
  if (bodyless) {
    for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null) url.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }
  if (opts.dryRun) url.searchParams.set("dry_run", "1");
  return { method: op.method, url: url.toString(), ...(bodyless ? {} : { body: JSON.stringify(rest) }) };
}

export function createClient(opts: ClientOptions) {
  const f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return {
    async call<T = unknown>(name: OperationName, input: Record<string, unknown> = {}, extra: CallOptions = {}): Promise<T> {
      const op = OPERATION_BY_NAME.get(name);
      if (!op) throw new Error(`unknown operation ${name}`);
      const req = requestFor(op, input, opts.baseUrl, extra);
      const auth = typeof opts.headers === "function" ? await opts.headers(req.method, req.url) : (opts.headers ?? {});
      const res = await f(req.url, {
        method: req.method,
        headers: {
          ...(req.body ? { "content-type": "application/json" } : {}),
          ...(extra.idempotencyKey ? { "idempotency-key": extra.idempotencyKey } : {}),
          ...auth,
        },
        ...(req.body ? { body: req.body } : {}),
        ...(opts.credentials ? { credentials: opts.credentials } : {}),
      });
      const type = res.headers.get("content-type") ?? "";
      if (!type.includes("application/json")) {
        throw new TodospaceError(res.status, { error: { code: res.ok ? "internal" : "unavailable", message: `expected JSON, got ${type || "no content type"} (HTTP ${res.status})` } });
      }
      const body = (await res.json()) as T & { error?: { code: string; message: string } };
      if (!res.ok) throw new TodospaceError(res.status, body);
      return body;
    },
  };
}

export type TodospaceClient = ReturnType<typeof createClient>;
