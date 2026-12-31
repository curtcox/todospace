// Signing in from a browser, and devicebasedauth.org's events (PLAN §7). These answer browsers and
// DBA, so they are routes rather than operations.
import type { Hono } from "hono";
import { DISCOVERY_PATHS, SIGN_IN_PATHS, SIGN_IN_PROBLEM_PARAM, SYSTEM_ACTOR, audienceFile, isRecord, mcpResource, type SignInProblem } from "@todospace/spec";
import { NO_LIMITS } from "../analysis/capabilities.ts";
import { BODY_LIMIT, readText } from "../body.ts";
import { myOrganizations } from "../directory/organizations.ts";
import { namespaceOf, type AppEnv, type Env } from "../env.ts";
import { noteRevoked, revokeWorker } from "../ops/org.ts";
import { beginSignIn, finishSignIn, issuerOf, readEvent, type OidcState, type Revocation } from "../providers/dba.ts";
import { NOT_CACHED, apiJson } from "../respond.ts";
import { clearCookie, readCookie, setCookie } from "./cookies.ts";
import { hasCredential, revoke } from "./credentials.ts";
import { endSession, endSessionsOf, hasSession, startSession } from "./sessions.ts";

/** What a sign-in needs again when the browser comes back, kept in that browser: so only the one that started it can finish it. */
const PENDING_COOKIE = "todospace_signin";
const PENDING_MS = 600_000;
type Pending = OidcState & { back: string };

function readPending(env: Env, headers: Headers): Pending | null {
  try {
    const v: unknown = JSON.parse(decodeURIComponent(readCookie(env, headers, PENDING_COOKIE) ?? ""));
    if (isRecord(v) && typeof v.state === "string" && typeof v.nonce === "string" && typeof v.verifier === "string" && typeof v.back === "string") return { state: v.state, nonce: v.nonce, verifier: v.verifier, back: v.back };
  } catch {
    // None, or not ours: the same as none.
  }
  return null;
}

/** A page of this site to return to; the home page for anything else. */
export function pageHere(env: Env, asked: string | undefined): string {
  const home = new URL("/", env.PUBLIC_URL);
  const to = asked !== undefined && URL.canParse(asked, home) ? new URL(asked, home) : home;
  // Rebuilt from the path, whose first // would name another host.
  return to.origin === home.origin ? `/${to.pathname.replace(/^\/+/, "")}${to.search}` : "/";
}

function goTo(location: string, cookies: readonly string[]): Response {
  const headers = new Headers({ ...NOT_CACHED, location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/**
 * End what a revoked credential was doing: its sessions, and the leases of those it leaves with no
 * way in. Its worker may have another credential, and a person another browser signed in. Doing it
 * again does nothing more, and finishes what an attempt that died did not.
 */
async function applyRevocation(env: Env, revocation: Revocation, now: number): Promise<void> {
  const caller = await revoke(env, revocation, now);
  const signedOut = await endSessionsOf(env, revocation.credentialId, now);
  const workers = new Map(signedOut.map((member) => [member, member]));
  if (caller !== null) workers.set(caller.principal, caller.member);
  const systemIn = (org: string) => ({ org, actor: SYSTEM_ACTOR, credential: null, ...NO_LIMITS, now });
  for (const [principal, member] of workers) {
    if ((await hasCredential(env, principal, now)) || (principal === member && (await hasSession(env, member, now)))) continue;
    const organizations = await myOrganizations(env.DB, member);
    await Promise.all(organizations.map((o) => revokeWorker(env, systemIn(o.id), { principal })));
  }
  // What it did just before is looked at, whatever way in its worker still has.
  for (const [principal, member] of workers) {
    await Promise.all((await myOrganizations(env.DB, member)).map((o) => noteRevoked(env, systemIn(o.id), revocation.credentialId, principal)));
  }
}

export function registerAuthRoutes(app: Hono<AppEnv>): void {
  app.get(DISCOVERY_PATHS.audience, (c) => c.json(audienceFile(c.env.PUBLIC_URL, c.env.OWNER_DBA_ACCOUNT ? [c.env.OWNER_DBA_ACCOUNT] : [], namespaceOf(c.env))));
  app.get(DISCOVERY_PATHS.mcpResource, (c) => c.json(mcpResource(c.env.PUBLIC_URL, issuerOf(c.env), namespaceOf(c.env))));

  app.get(SIGN_IN_PATHS.start, async (c) => {
    const back = pageHere(c.env, c.req.query("return"));
    let begun: Awaited<ReturnType<typeof beginSignIn>>;
    try {
      begun = await beginSignIn(c.env);
    } catch (e) {
      console.warn("could not start a sign-in", e);
      return goTo(problemPage("unreachable"), []);
    }
    const pending: Pending = { ...begun.state, back };
    return goTo(begun.url, [setCookie(c.env, PENDING_COOKIE, encodeURIComponent(JSON.stringify(pending)), PENDING_MS)]);
  });

  app.get(SIGN_IN_PATHS.callback, async (c) => {
    const forget = clearCookie(c.env, PENDING_COOKIE);
    const pending = readPending(c.env, c.req.raw.headers);
    if (pending === null) return goTo(problemPage("stale"), [forget]);
    const who = await finishSignIn(c.env, new URL(c.req.url).searchParams, pending);
    if ("problem" in who) return goTo(problemPage(who.problem), [forget]);
    // The session this one replaces, if they signed in again.
    await endSession(c.env, c.req.raw.headers);
    return goTo(pageHere(c.env, pending.back), [forget, await startSession(c.env, who, Date.now())]);
  });

  // A form's POST: the browser sends the cookie only from our own pages (SameSite).
  app.post(SIGN_IN_PATHS.end, async (c) => goTo("/", [await endSession(c.env, c.req.raw.headers)]));

  app.post(SIGN_IN_PATHS.events, async (c) => {
    const now = Date.now();
    const revocations = await readEvent(c.env, await readText(c.req.raw, BODY_LIMIT.event));
    for (const r of revocations) await applyRevocation(c.env, r, now);
    return apiJson({ received: revocations.length });
  });
}

const problemPage = (problem: SignInProblem): string => `/?${SIGN_IN_PROBLEM_PARAM}=${problem}`;
