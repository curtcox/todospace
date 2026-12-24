// devicebasedauth.org (PLAN §7): verifies its credentials offline with its own library, signs
// people in from a browser, and reads its events. The rest of the Worker sees only what this file
// exports; in local mode, unless DBA_ISSUER names a real issuer, dba-local.ts answers for it.
import { APPROVAL_RETRY_S, DBA_ISSUER, ERRORS, SIGN_IN_PATHS, audienceOf, type ErrorCode, type SignInProblem, type StepUpReason } from "@todospace/spec";
import { VerificationError, createOidcClient, createVerifier, credentialDeviceKeyId, durableReplayCache, isWorkload, sha256b64u, type CredentialPayload, type OidcState, type OnlineAnswer, type StatusEntry, type Verifier } from "@devicebasedauth/verify";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { GATE_PENDING, answerLocally, localIssuer } from "./dba-local.ts";
import { providerFetch } from "./http.ts";

export { ReplayCacheDO } from "@devicebasedauth/verify";

/** How stale a revocation may be when its event did not arrive (PLAN §7). */
const STATUS_TTL_S = 60;

/** Whether local mode's own issuer stands in for devicebasedauth.org. */
const standsIn = (env: Env): boolean => allowsLocalDev(env) && !env.DBA_ISSUER;

/** Whose credentials this instance accepts. */
export const issuerOf = (env: Env): string => (standsIn(env) ? localIssuer(env) : (env.DBA_ISSUER ?? DBA_ISSUER));

const fetcherOf = (env: Env) => (url: string, init?: RequestInit) => (standsIn(env) ? answerLocally(env, new Request(url, init)) : providerFetch(env, url, init));

/** What the issuer knows this site by when it asks for a decision; undefined where the owner has set none. */
const siteKeyOf = (env: Env): string | undefined => (standsIn(env) ? "stand-in" : env.DBA_API_KEY);

/** One verifier per isolate: it keeps the issuer's keys and status lists. */
let kept: { key: string; verifier: Verifier } | null = null;
function verifierOf(env: Env): Verifier {
  const apiKey = siteKeyOf(env);
  const key = JSON.stringify([issuerOf(env), env.PUBLIC_URL, apiKey]);
  if (kept?.key !== key) {
    kept = {
      key,
      verifier: createVerifier({
        audience: audienceOf(env.PUBLIC_URL),
        issuer: issuerOf(env),
        fetch: fetcherOf(env),
        replay: durableReplayCache(env.DBA_REPLAY),
        acceptConnectorTokens: true,
        ...(apiKey ? { online: { apiKey } } : {}),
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
  /** The resources its grants allow an action on if the issuer agrees, at each use: a use is counted, or someone approves it. */
  allowsIfAsked: (action: string) => string[];
  /** Ask the issuer for one use. Throws unless it allows it. */
  ask: (use: AskedUse) => Promise<Allowed>;
  /** Throws once the credential has expired or been revoked. */
  recheck: () => Promise<void>;
}

/** One use of a credential, for its issuer to decide. */
interface AskedUse {
  action: string;
  resource: string | null;
  /** What is asked, whole: an approval is for this and nothing else. */
  request: string;
}
interface Allowed {
  /** Someone approved it just now, not a timeout. */
  approved: boolean;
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

/** A use that takes an approval, by a credential whose grants for it name nobody to give one. */
export const noApprover = (action: string) =>
  new ApiError("forbidden", `this needs an approval each time, which this credential's ${action} does not ask for: grant it with require.step_up, or with gates that deny when nobody answers`, { reason: "approval_not_asked_for", action });

/** The issuer's codes for a use that waits for an approval. */
const WAITS: readonly string[] = [GATE_PENDING, "step_up_required" satisfies ErrorCode];

function decided(r: OnlineAnswer, action: string): Allowed {
  if (r.allow) return { approved: r.gates !== undefined && r.gates.length > 0 && r.gates.every((g) => g.by === "answer") };
  if (r.cost_microdollars === undefined) {
    console.error("devicebasedauth.org made no decision", r.status, r.code, r.message);
    throw new ApiError("unavailable", "devicebasedauth.org could not decide whether to allow this", { reason: "issuer_did_not_decide" });
  }
  if (r.gate_request !== undefined && WAITS.includes(r.code ?? "")) {
    const approve_url = r.gate_request.approve_url ?? r.step_up?.approve_url;
    throw new ApiError("step_up_required", "this waits for an approval, which devicebasedauth.org has asked for: make the same call again until it is given", {
      reason: "approval_pending" satisfies StepUpReason,
      retry_after_s: Math.max(APPROVAL_RETRY_S, r.gate_request.retry_after ?? 0),
      ...(approve_url === undefined ? {} : { approve_url }),
    });
  }
  if (r.gate_request === undefined && (r.code === "gate_required" || r.reasons?.includes("gate_required"))) throw noApprover(action);
  throw new ApiError("forbidden", `devicebasedauth.org did not allow ${action}: ${r.message ?? r.code ?? "it gave no reason"}`, { reason: r.code ?? "not_allowed", reasons: r.reasons ?? [] });
}

async function askIssuer(env: Env, verifier: Verifier, request: Request, { action, resource, request: asked }: AskedUse): Promise<Allowed> {
  if (!siteKeyOf(env)) throw new ApiError("forbidden", `this credential's ${action} is for devicebasedauth.org to decide at each use, which this instance has not set up`, { reason: "online_not_set_up" });
  const answer = await verifier.verifyOnline(request, { action, ...(resource === null ? {} : { resource }), body_sha256: await sha256b64u(asked) }).catch((e: unknown) => {
    console.warn("could not ask devicebasedauth.org", e);
    throw new ApiError("unavailable", "devicebasedauth.org could not be reached to decide this", { reason: "issuer_unreachable" });
  });
  return decided(answer, action);
}

/** Who the request's credential says is calling, and what it allows. Throws when it does not hold. */
export async function identify(env: Env, request: Request): Promise<DbaIdentity> {
  const verifier = verifierOf(env);
  const r = await verifier.authenticateRequest(request);
  if (!r.ok) throw refusal(r);
  const { payload, proof, confirmation, clientCert } = r;
  const evidence = { request, proof, confirmation, clientCert, resolved: await verifier.lookUp(payload) };
  /** The resources of the grants that decide so, each grant by itself, on a resource it names. */
  const resourcesWhere = (action: string, so: (d: ReturnType<Verifier["decide"]>) => boolean): string[] => [
    ...new Set(
      payload.grants.flatMap((grant) => {
        const resources = grant.resources ?? ["*"];
        const resource = resources[0];
        return resource !== undefined && so(verifier.decide({ ...payload, grants: [grant] }, { action, resource }, evidence)) ? resources : [];
      }),
    ),
  ];
  return {
    account: payload.acct,
    device: credentialDeviceKeyId(payload) ?? payload.sub,
    deviceName: payload.device?.name ?? "",
    kind: isWorkload(payload) ? "workload" : PERSONAL.includes(payload.device?.kind ?? "") ? "human" : "agent",
    credentialId: payload.cid,
    status: statusKey(payload.status.status_list),
    expiresAt: payload.exp * 1000,
    allows: (action) => resourcesWhere(action, (d) => d.allow),
    allowsIfAsked: (action) => resourcesWhere(action, (d) => d.online_required),
    ask: (use) => askIssuer(env, verifier, request, use),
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
