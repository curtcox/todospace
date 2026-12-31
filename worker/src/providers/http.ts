// The only place the Worker makes outbound HTTP requests (AGENTS.md; checked by eslint). Real
// providers use it; it refuses private hosts and plain HTTP outside local mode, and never follows
// redirects unchecked.
import { isHttps } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError, NOT_SET_UP } from "../errors.ts";

/** Whether a hostname means the computer it is used on. */
export const isLoopback = (host: string): boolean => /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(host);

/** Whether an IPv4 address, as its four bytes, is one the public internet does not route to one host. */
function isPrivateV4([a = 0, b = 0]: readonly number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  return (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/** An IPv6 address, as a URL's hostname writes it (without brackets), as its eight groups. */
function groupsOf(address: string): number[] {
  const [before = [], after = []] = address.split("::").map((side) => side.split(":").filter(Boolean));
  return [...before, ...Array<string>(Math.max(0, 8 - before.length - after.length)).fill("0"), ...after].map((g) => parseInt(g, 16));
}

function isPrivateV6(address: string): boolean {
  const g = groupsOf(address);
  const [first = 0, , , , , sixth = 0, high = 0, low = 0] = g;
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00) return true;
  if (!g.slice(0, 5).every((x) => x === 0)) return false;
  // ::, ::1 and the like, or an IPv4 address written as IPv6.
  return sixth === 0 || (sixth === 0xffff && isPrivateV4([high >> 8, high & 0xff, low >> 8, low & 0xff]));
}

/** Whether a URL's hostname, which the URL parser has put in one form, is an address or name only a private network has. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h.startsWith("[")) return isPrivateV6(h.slice(1, -1));
  if (/^\d+(\.\d+){3}$/.test(h)) return isPrivateV4(h.split(".").map(Number));
  return /(^|\.)(localhost|local|internal)\.?$/.test(h);
}

/** Why a service gave no answer at all. */
export const NOT_REACHED = "could not be reached";

export async function providerFetch(env: Env, url: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(url);
  const local = allowsLocalDev(env);
  if (!local && !isHttps(url)) throw new ApiError("unavailable", "providers are reached over HTTPS only", { reason: NOT_SET_UP.insecure });
  if (!local && isPrivateHost(u.hostname)) throw new ApiError("unavailable", "providers on private hosts are refused", { reason: NOT_SET_UP.privateHost });
  return fetch(u, { ...init, redirect: "manual" });
}
