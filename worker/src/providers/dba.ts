// devicebasedauth.org (PLAN §7): verifies its credentials offline with its own library, signs
// people in from a browser, and reads its events. The rest of the Worker sees only what this file
// exports; in local mode, unless DBA_ISSUER names a real issuer, dba-local.ts answers for it.
import { DBA_ISSUER, ERRORS, SIGN_IN_PATHS, audienceOf, type ErrorCode, type SignInProblem } from "@todospace/spec";
import { VerificationError, createOidcClient, createVerifier, credentialDeviceKeyId, durableReplayCache, isWorkload, type CredentialPayload, type OidcState, type StatusEntry, type Verifier } from "@devicebasedauth/verify";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { answerLocally, localIssuer } from "./dba-local.ts";
import { providerFetch } from "./http.ts";

export { ReplayCacheDO } from "@devicebasedauth/verify";

/** How stale a revocation may be when its event did not arrive (PLAN §7). */
const STATUS_TTL_S = 60;

/** Whether local mode's own issuer stands in for devicebasedauth.org. */
const standsIn = (env: Env): boolean => allowsLocalDev(env) && !env.DBA_ISSUER;

/** Whose credentials this instance accepts. */
export const issuerOf = (env: Env): string => (standsIn(env) ? localIssuer(env) : (env.DBA_ISSUER ?? DBA_ISSUER));

const fetcherOf = (env: Env) => (url: string, init?: RequestInit) => (standsIn(env) ? answerLocally(env, new Request(url, init)) : providerFetch(env, url, init));

/** One verifier per isolate: it keeps the issuer's keys and status lists. */
let kept: { key: string; verifier: Verifier } | null = null;
function verifierOf(env: Env): Verifier {
  const key = `${issuerOf(env)} ${env.PUBLIC_URL}`;
  if (kept?.key !== key) {
    kept = {
      key,
      verifier: createVerifier({
        audience: audienceOf(env.PUBLIC_URL),
        issuer: issuerOf(env),
        fetch: fetcherOf(env),
        replay: durableReplayCache(env.DBA_REPLAY),
        acceptConnectorTokens: true,
        // The stand-in costs nothing to ask, and its state may be cleared at any time.
        ...(standsIn(env) ? { statusTtl: 0, jwksCooldown: 0, failureBackoff: 0 } : { statusTtl: STATUS_TTL_S }),
      }),
    };
  }
  return kept.verifier;
}

/** A credential's place in the issuer's list of revoked ones: what a revocation names. */
const statusKey = (s: StatusEntry): string => `${s.uri}#${String(s.idx)}`;

/** The device kinds a person holds in their hands; anything else runs by itself. */
const PERSONAL = ["browser", "phone", "tablet", "desktop"];

export interface DbaIdentity {
  account: string;
  /** The device, or the MCP client's connection, by an id that lasts as long as it does. */
  device: string;
  deviceName: string;
  kind: "human" | "agent" | "workload";
  credentialId: string;
  /** Where the issuer marks it revoked. */
  status: string;
  /** ms since the epoch. */
  expiresAt: number;
  /** The resources its grants allow an action on now, as patterns: exact, or a prefix ending in "*". None when they do not allow it. */
  allows: (action: string) => string[];
  /** Throws once the credential has expired or been revoked. */
  recheck: () => Promise<void>;
}

export const credentialRevoked = () => new ApiError("credential_revoked", "this credential was revoked by its owner");

/** DBA's codes that have one of ours; the rest go by status. */
const OURS: Readonly<Partial<Record<string, ErrorCode>>> = { revoked: "credential_revoked" };

function refusal(r: { status: number; code: string; message?: string }): ApiError {
  const code = OURS[r.code] ?? (r.status === ERRORS.unavailable.status ? "unavailable" : r.status === ERRORS.forbidden.status ? "forbidden" : "unauthenticated");
  return new ApiError(code, `devicebasedauth.org credential refused: ${r.message ?? r.code}`, { reason: r.code });
}

async function recheck(verifier: Verifier, payload: CredentialPayload): Promise<void> {
  if (payload.exp * 1000 <= Date.now()) throw new ApiError("unauthenticated", "this credential has expired", { reason: "credential_expired" });
  let over: boolean;
  try {
    over = await verifier.isRevoked(payload);
  } catch (e) {
    if (e instanceof VerificationError) throw refusal({ status: ERRORS.unavailable.status, code: e.code, message: e.message });
    throw e;
  }
  if (over) throw credentialRevoked();
}

/** Who the request's credential says is calling, and what it allows. Throws when it does not hold. */
export async function identify(env: Env, request: Request): Promise<DbaIdentity> {
  const verifier = verifierOf(env);
  const r = await verifier.authenticateRequest(request);
  if (!r.ok) throw refusal(r);
  const { payload, proof, confirmation, clientCert } = r;
  const evidence = { request, proof, confirmation, clientCert, resolved: await verifier.lookUp(payload) };
  return {
    account: payload.acct,
    device: credentialDeviceKeyId(payload) ?? payload.sub,
    deviceName: payload.device?.name ?? "",
    kind: isWorkload(payload) ? "workload" : PERSONAL.includes(payload.device?.kind ?? "") ? "human" : "agent",
    credentialId: payload.cid,
    status: statusKey(payload.status.status_list),
    expiresAt: payload.exp * 1000,
    allows: (action) => [...new Set(payload.grants.flatMap((grant) => {
      const resources = grant.resources ?? ["*"];
      // Each grant by itself, on a resource it names: whether its other conditions hold.
      const resource = resources[0];
      return resource !== undefined && verifier.decide({ ...payload, grants: [grant] }, { action, resource }, evidence).allow ? resources : [];
    }))],
    recheck: () => recheck(verifier, payload),
  };
}

export interface Revocation {
  status: string;
  credentialId: string;
  expiresAt: number;
}

/** The credentials a signed event from the issuer says are revoked. Throws for an event that is not its own. */
export async function readEvent(env: Env, body: string): Promise<Revocation[]> {
  const r = await verifierOf(env).handleEvent(body);
  if (!r.ok) throw new ApiError(r.status === ERRORS.unavailable.status ? "unavailable" : "bad_request", `not an event from ${issuerOf(env)}: ${r.message ?? r.code}`, { reason: r.code });
  return (r.payload.credentials ?? []).map((c) => ({ status: statusKey(c.status), credentialId: c.cid, expiresAt: c.exp * 1000 }));
}

// ---- Signing in from a browser: OpenID Connect, with PKCE

const oidcOf = (env: Env) =>
  createOidcClient({ clientId: audienceOf(env.PUBLIC_URL), redirectUri: new URL(SIGN_IN_PATHS.callback, env.PUBLIC_URL).href, issuer: issuerOf(env), fetch: fetcherOf(env) });

/** Where to send the browser, and what to keep until it comes back. */
export const beginSignIn = (env: Env): Promise<{ url: string; state: OidcState }> => oidcOf(env).begin({ scope: "openid profile" });

/** Who signed in, once the browser is back; or why not. */
export async function finishSignIn(env: Env, params: URLSearchParams, state: OidcState): Promise<{ account: string; name: string; credentialId: string | null } | { problem: SignInProblem }> {
  try {
    const claims = await oidcOf(env).finish(params, state);
    return { account: claims.acct ?? claims.sub, name: claims.name ?? "", credentialId: claims.cid ?? null };
  } catch (e) {
    console.warn("sign-in with devicebasedauth.org failed", e);
    const code: unknown = e instanceof Error && "code" in e ? e.code : undefined;
    // Refusals carry DBA's code; without one, no answer could be read.
    return { problem: code === undefined || code === "issuer_unavailable" ? "unreachable" : "declined" };
  }
}

export type { OidcState } from "@devicebasedauth/verify";
