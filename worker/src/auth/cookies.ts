// The cookies sign-in uses: read only by the Worker, and never sent with another site's requests
// other than a link here. Over HTTPS the __Host- prefix keeps other hosts of the domain from setting them.
import { isHttps } from "@todospace/spec";
import type { Env } from "../env.ts";

const isSecure = (env: Env): boolean => isHttps(env.PUBLIC_URL);
const nameOf = (env: Env, name: string): string => (isSecure(env) ? `__Host-${name}` : name);

export const setCookie = (env: Env, name: string, value: string, lifetime_ms: number): string =>
  `${nameOf(env, name)}=${value}; Path=/; Max-Age=${String(Math.floor(lifetime_ms / 1000))}; HttpOnly; SameSite=Lax${isSecure(env) ? "; Secure" : ""}`;

export const clearCookie = (env: Env, name: string): string => setCookie(env, name, "", 0);

export function readCookie(env: Env, headers: Headers, name: string): string | null {
  const start = `${nameOf(env, name)}=`;
  const found = (headers.get("cookie") ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(start));
  return found === undefined || found === start ? null : found.slice(start.length);
}
