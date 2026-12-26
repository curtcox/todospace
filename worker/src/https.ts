// An instance whose address is https answers nothing over plain HTTP (docs/security.md). Cloudflare
// gives a custom domain's plain HTTP requests to the Worker too, unless the domain's owner turned on
// Always Use HTTPS, and a request's URL says how it came. In local mode the address is http, and
// none of this applies.
import { isHttps, type HttpMethod } from "@todospace/spec";
import { CREDENTIAL_HEADER } from "./auth/index.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";

/** What a browser is told to remember: to come over HTTPS for a year. Of this host only: the domain's others are not ours to speak for. */
const REMEMBER_HTTPS = "max-age=31536000";
/** How a page is asked for: these change nothing. */
export const PAGE_METHODS: readonly (HttpMethod | "HEAD")[] = ["GET", "HEAD"];
/** The headers a credential, or the proof of one, comes in. The session's cookie is Secure, so no browser sends it over plain HTTP. */
const CREDENTIAL_HEADERS = [CREDENTIAL_HEADER, "dpop"] as const;

/**
 * The answer to a request that came over plain HTTP, or null when it may go on. Reading without a
 * credential is sent to the same address over HTTPS. Anything else is refused, so that its sender
 * notices: redirected, it would work, and go on sending what it carries for anyone to read.
 */
export function plainHttp(env: Env, req: Request): Response | null {
  if (!isHttps(env.PUBLIC_URL) || isHttps(req.url)) return null;
  const reads = PAGE_METHODS.some((m) => m === req.method);
  if (!reads || CREDENTIAL_HEADERS.some((h) => req.headers.has(h)))
    throw new ApiError("bad_request", `call ${env.PUBLIC_URL}: this came over plain HTTP, which anyone on the way can read, and nothing was done. Replace any token it carried`, { reason: "plain_http" });
  const there = new URL(req.url);
  there.protocol = "https";
  return new Response(null, { status: 301, headers: { location: there.href } });
}

/** Ask whoever came over HTTPS to always do so. */
export function rememberHttps(env: Env, req: Request, headers: Headers): void {
  if (isHttps(env.PUBLIC_URL) && isHttps(req.url)) headers.set("strict-transport-security", REMEMBER_HTTPS);
}
