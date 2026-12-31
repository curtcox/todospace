// Authentication for every surface (PLAN §7): devicebasedauth.org credentials, a browser's session,
// and local mode's LocalDev names, in local and test environments only.
import { LOCALDEV_REFUSED, LOCALDEV_SCHEME, SCOPES, qualify } from "@todospace/spec";
import { allowsLocalDev, namespaceOf, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { countCaller } from "../limits.ts";
import { identify, noApprover, type DbaIdentity } from "../providers/dba.ts";
import { admit, refuseRevoked } from "./credentials.ts";
import { parseLocalDev } from "./local.ts";
import { dbaMember, type Grants, type Principal } from "./principal.ts";
import { fromSession } from "./sessions.ts";

/** The header a credential comes in. */
export const CREDENTIAL_HEADER = "authorization";

/** The principal for a request, or null when it presents no credential at all. Counts the request against their rate. */
export async function authenticate(env: Env, req: Request): Promise<Principal | null> {
  const principal = await identifyCaller(env, req);
  if (principal !== null) await countCaller(env, principal);
  return principal;
}

async function identifyCaller(env: Env, req: Request): Promise<Principal | null> {
  const header = req.headers.get(CREDENTIAL_HEADER);
  if (!header) return fromSession(env, req.headers);
  const scheme = header.split(" ", 1)[0] ?? "";
  switch (scheme.toLowerCase()) {
    case LOCALDEV_SCHEME:
      if (!allowsLocalDev(env)) throw new ApiError("unauthenticated", "LocalDev credentials work only in local mode", { reason: LOCALDEV_REFUSED });
      return parseLocalDev(header, req.headers);
    case "dba":
    case "bearer":
      return fromDba(env, req);
    default:
      throw new ApiError("unauthenticated", `unknown authorization scheme ${JSON.stringify(scheme)}`, { reason: "unknown_scheme" });
  }
}

/** Asks the issuer about a request's use once, whatever asks: its proof is good for one question, and the answer for the call it came with. */
function askedOnce(ask: DbaIdentity["ask"], namespace: string): Principal["confirm"] {
  let first: { of: string; answer: ReturnType<typeof ask> } | null = null;
  return async ({ scope, resource, request, approved, charged }) => {
    const action = qualify(scope, namespace);
    const of = `${action} ${request}`;
    first ??= { of, answer: charged(() => ask({ action, resource, request })) };
    if (first.of !== of) throw new ApiError("forbidden", `devicebasedauth.org has decided another use of this credential for the same request, so ${action} needs a request of its own`, { reason: "one_decision_a_request" });
    const answer = await first.answer;
    if (approved && !answer.approved) throw noApprover(action);
  };
}

async function fromDba(env: Env, req: Request): Promise<Principal> {
  const who = await identify(env, req);
  const member = dbaMember(who.account);
  const id = who.kind === "human" ? member : `${member}/${who.device}`;
  const grantsOf = (allowed: (action: string) => string[]): Grants => new Map(SCOPES.map((scope) => [scope, allowed(qualify(scope, namespaceOf(env)))] as const).filter(([, resources]) => resources.length > 0));
  await admit(env, { credentialId: who.credentialId, status: who.status, principal: id, member, expiresAt: who.expiresAt });
  return {
    id,
    member,
    kind: who.kind,
    displayName: who.deviceName || who.account,
    grants: grantsOf(who.allows),
    online: grantsOf(who.allowsIfAsked),
    credentialId: who.credentialId,
    recheck: async () => {
      await refuseRevoked(env, who.status);
      await who.recheck();
    },
    confirm: askedOnce(who.ask, namespaceOf(env)),
  };
}
