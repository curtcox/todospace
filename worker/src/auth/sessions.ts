// Browser sessions (PLAN §7): a random token in a cookie, which only the browser holds; D1 keeps
// its hash. The only SQL on the sessions table (eslint: todospace/table-owner).
import { DAY_MS, GRANTABLE_SCOPES, MINUTE_MS, SESSION_HEADER, SIGN_IN_PATHS, type StepUpReason } from "@todospace/spec";
import type { Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { randomDigits } from "../ids.ts";
import { clearCookie, readCookie, setCookie } from "./cookies.ts";
import { dbaAccount, dbaMember, everywhere, type Principal } from "./principal.ts";

const COOKIE = "todospace_session";
const LIFETIME_MS = 7 * DAY_MS;
/** 32 base-32 digits: 160 random bits. */
const TOKEN_LENGTH = 32;

export interface SignedIn {
  account: string;
  name: string;
  /** The device credential used, which ends the session when it is revoked. */
  credentialId: string | null;
}

/** Start a session. Answers its Set-Cookie header. */
export async function startSession(env: Env, who: SignedIn, now: number): Promise<string> {
  const token = randomDigits(TOKEN_LENGTH);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, account, display_name, credential_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(
      await sha256Hex(token),
      who.account,
      who.name || who.account,
      who.credentialId,
      now,
      now + LIFETIME_MS,
    ),
  ]);
  return setCookie(env, COOKIE, token, LIFETIME_MS);
}

type Row = { account: string; display_name: string; credential_id: string | null; created_at: number };
const find = (env: Env, hash: string): Promise<Row | null> =>
  env.DB.prepare("SELECT account, display_name, credential_id, created_at FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(hash, Date.now()).first<Row>();

/** How long after signing in a person need not do so again to approve what they do: as long as DBA's own dashboard takes. */
export const FRESH_MS = 10 * MINUTE_MS;

const over = () => new ApiError("unauthenticated", "this browser session has ended: sign in again", { reason: "session_ended" });

/** Who the request's session says is calling; null without one, or without the header that shows our own page sent it. */
export async function fromSession(env: Env, headers: Headers): Promise<Principal | null> {
  if (headers.get(SESSION_HEADER.name) !== SESSION_HEADER.value) return null;
  const token = readCookie(env, headers, COOKIE);
  if (token === null) return null;
  const hash = await sha256Hex(token);
  const row = await find(env, hash);
  if (row === null) throw over();
  const member = dbaMember(row.account);
  return {
    id: member,
    member,
    kind: "human",
    displayName: row.display_name,
    grants: everywhere(GRANTABLE_SCOPES),
    online: new Map(),
    credentialId: row.credential_id ?? "browser-session",
    recheck: async () => {
      if ((await find(env, hash)) === null) throw over();
    },
    confirm: async ({ approved }) => {
      if (approved && row.created_at + FRESH_MS <= Date.now()) throw new ApiError("step_up_required", "sign in again to show that it is you, then do this again", { reason: "sign_in_again" satisfies StepUpReason, sign_in: SIGN_IN_PATHS.start });
    },
  };
}

/** End the request's session, if it has one. Answers the Set-Cookie header that forgets it. */
export async function endSession(env: Env, headers: Headers): Promise<string> {
  const token = readCookie(env, headers, COOKIE);
  if (token !== null) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return clearCookie(env, COOKIE);
}

/**
 * End the sessions signed in to with a credential. Answers whose they were, as organizations know
 * them: again if asked again, since the rows stay, expired, until someone next signs in.
 */
export async function endSessionsOf(env: Env, credentialId: string, now: number): Promise<string[]> {
  const { results } = await env.DB.prepare("UPDATE sessions SET expires_at = MIN(expires_at, ?) WHERE credential_id = ? RETURNING account").bind(now, credentialId).all<{ account: string }>();
  return [...new Set(results.map((r) => dbaMember(r.account)))];
}

/** Whether a person is signed in, in any browser. */
export async function hasSession(env: Env, member: string, now: number): Promise<boolean> {
  const account = dbaAccount(member);
  return account !== null && (await env.DB.prepare("SELECT 1 AS yes FROM sessions WHERE account = ? AND expires_at > ? LIMIT 1").bind(account, now).first()) !== null;
}
