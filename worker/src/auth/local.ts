// Local mode credentials (PLAN §6.3): `Authorization: LocalDev <name>`, with optional
// `X-LocalDev-Kind: human|agent|workload` and `X-LocalDev-Scopes: work:ask,tasks:read`.
// authenticate() refuses them outside local and test environments.
import { GRANTABLE_SCOPES, LOCALDEV_SCHEME, PRINCIPAL_KINDS, isPrincipalKind, isScope, type PrincipalKind, type Scope } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { everywhere, type Principal } from "./principal.ts";

/** Who a LocalDev principal is unless X-LocalDev-Kind says otherwise. */
const LOCAL_DEFAULT_KIND: PrincipalKind = "human";

/** Everything a person or agent may hold (not the system's own scopes), unless X-LocalDev-Scopes narrows it. */
const LOCAL_DEFAULT_SCOPES: readonly Scope[] = GRANTABLE_SCOPES;

export function parseLocalDev(header: string, headers: Headers): Principal {
  const name = header.slice(header.indexOf(" ") + 1).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
    throw new ApiError("unauthenticated", "LocalDev needs a name: letters, digits, '.', '_' or '-', up to 64", { reason: "bad_localdev_name" });
  }
  const kind = headers.get("x-localdev-kind") ?? LOCAL_DEFAULT_KIND;
  if (!isPrincipalKind(kind)) {
    throw new ApiError("unauthenticated", `X-LocalDev-Kind must be one of ${PRINCIPAL_KINDS.join(", ")}`, { reason: "bad_localdev_kind" });
  }
  const scopesHeader = headers.get("x-localdev-scopes");
  let scopes: Scope[] = [...LOCAL_DEFAULT_SCOPES];
  if (scopesHeader !== null) {
    const asked = scopesHeader.split(",").map((x) => x.trim()).filter(Boolean);
    const unknown = asked.filter((x) => !isScope(x));
    if (unknown.length) throw new ApiError("unauthenticated", `unknown scopes: ${unknown.join(", ")}`, { reason: "bad_localdev_scopes" });
    scopes = asked.filter(isScope);
  }
  const id = `local:${name}`;
  return {
    id,
    member: id,
    kind,
    displayName: name,
    grants: everywhere(scopes),
    credentialId: LOCALDEV_SCHEME,
    online: new Map(),
    recheck: async () => undefined,
    // A name is all it takes to be anyone here, so there is nobody else to ask.
    confirm: async () => undefined,
  };
}
