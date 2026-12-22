// Authentication for every surface (PLAN §7): devicebasedauth.org credentials, a browser's session,
// and local mode's LocalDev names, in local and test environments only.
import { LOCALDEV_REFUSED, LOCALDEV_SCHEME, SCOPES, qualify } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { countCaller } from "../limits.ts";
import { identify } from "../providers/dba.ts";
import { admit, refuseRevoked } from "./credentials.ts";
import { parseLocalDev } from "./local.ts";
import { dbaMember, type Principal } from "./principal.ts";
import { fromSession } from "./sessions.ts";

/** The principal for a request, or null when it presents no credential at all. Counts the request against their rate. */
export async function authenticate(env: Env, req: Request): Promise<Principal | null> {
  const principal = await identifyCaller(env, req);
  if (principal !== null) await countCaller(env, principal);
  return principal;
}

async function identifyCaller(env: Env, req: Request): Promise<Principal | null> {
  const header = req.headers.get("authorization");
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

async function fromDba(env: Env, req: Request): Promise<Principal> {
  const who = await identify(env, req);
  const member = dbaMember(who.account);
  const id = who.kind === "human" ? member : `${member}/${who.device}`;
  await admit(env, { credentialId: who.credentialId, status: who.status, principal: id, member, expiresAt: who.expiresAt });
  return {
    id,
    member,
    kind: who.kind,
    displayName: who.deviceName || who.account,
    grants: new Map(SCOPES.map((scope) => [scope, who.allows(qualify(scope))] as const).filter(([, resources]) => resources.length > 0)),
    credentialId: who.credentialId,
    recheck: async () => {
      await refuseRevoked(env, who.status);
      await who.recheck();
    },
  };
}
