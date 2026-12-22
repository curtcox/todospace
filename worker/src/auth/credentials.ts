// What this instance keeps about devicebasedauth.org credentials (PLAN §7): which have called, and
// which were revoked. DBA tells us of a revocation at once; its status list, which is cached for
// up to a minute, is the check behind that. The only SQL on these tables (eslint: todospace/table-owner).
import type { Env } from "../env.ts";
import { credentialRevoked, type Revocation } from "../providers/dba.ts";

const revokedAt = (db: D1Database, status: string) => db.prepare("SELECT 1 AS yes FROM revocations WHERE status = ?").bind(status);

/** Throws if DBA told us the credential was revoked. */
export async function refuseRevoked(env: Env, status: string): Promise<void> {
  if ((await revokedAt(env.DB, status).first()) !== null) throw credentialRevoked();
}

/** A credential and who it calls as. */
interface Caller {
  credentialId: string;
  status: string;
  /** Who it calls as, and who organizations know it as. */
  principal: string;
  member: string;
  expiresAt: number;
}

/** Note that a credential called, so that revoking it finds its worker; throws if it is revoked. */
export async function admit(env: Env, c: Caller): Promise<void> {
  const [revoked] = await env.DB.batch([
    revokedAt(env.DB, c.status),
    // Writes only the first time, and when the credential has been renewed; nothing for a revoked one.
    env.DB.prepare("INSERT INTO credentials (id, principal, member, expires_at) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM revocations WHERE status = ?) ON CONFLICT (id) DO UPDATE SET expires_at = excluded.expires_at WHERE excluded.expires_at > expires_at").bind(
      c.credentialId,
      c.principal,
      c.member,
      c.expiresAt,
      c.status,
    ),
  ]);
  if (revoked && revoked.results.length > 0) throw credentialRevoked();
}

/**
 * Keep a revocation. Answers who the credential called as, if it ever called. Its row stays, expired,
 * until a later revocation clears it: DBA sends an event again until it is answered, and the answer
 * must be the same if the first attempt died before it was acted on.
 */
export async function revoke(env: Env, r: Revocation, now: number): Promise<{ principal: string; member: string } | null> {
  const [, over] = await env.DB.batch<{ principal: string; member: string }>([
    env.DB.prepare("INSERT OR REPLACE INTO revocations (status, credential_id, expires_at) VALUES (?, ?, ?)").bind(r.status, r.credentialId, r.expiresAt),
    env.DB.prepare("UPDATE credentials SET expires_at = MIN(expires_at, ?) WHERE id = ? RETURNING principal, member").bind(now, r.credentialId),
    // Past these times an expired credential is refused for that.
    env.DB.prepare("DELETE FROM revocations WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM credentials WHERE expires_at <= ? AND id <> ?").bind(now, r.credentialId),
  ]);
  return over?.results[0] ?? null;
}

/** Whether a worker has a credential that has called and still works. */
export const hasCredential = async (env: Env, principal: string, now: number): Promise<boolean> =>
  (await env.DB.prepare("SELECT 1 AS yes FROM credentials WHERE principal = ? AND expires_at > ? LIMIT 1").bind(principal, now).first()) !== null;
