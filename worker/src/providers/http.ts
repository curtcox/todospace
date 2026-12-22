// The only place the Worker makes outbound HTTP requests (AGENTS.md; checked by eslint). Real
// providers use it; it refuses private hosts and plain HTTP outside local mode, and never follows
// redirects unchecked.
import { isHttps } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";

/** Whether a hostname means the computer it is used on. */
export const isLoopback = (host: string): boolean => /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(host);

export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (isLoopback(h) || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^(10|127)\.|^169\.254\.|^192\.168\.|^0\./.test(h)) return true;
  const m = /^172\.(\d+)\./.exec(h);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) return true;
  return false;
}

export async function providerFetch(env: Env, url: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(url);
  const local = allowsLocalDev(env);
  if (!local && !isHttps(url)) throw new ApiError("unavailable", "providers are reached over HTTPS only", { reason: "insecure_provider_url" });
  if (!local && isPrivateHost(u.hostname)) throw new ApiError("unavailable", "providers on private hosts are refused", { reason: "private_provider_host" });
  return fetch(u, { ...init, redirect: "manual" });
}
