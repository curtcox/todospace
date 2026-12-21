// Authentication for every surface. DBA credentials arrive in phase 3 (TASKS.md ^dba); until then
// only local mode's LocalDev credentials are accepted, and only in local and test environments.
import { LOCALDEV_REFUSED, LOCALDEV_SCHEME } from "@todospace/spec";
import { allowsLocalDev, type Env } from "../env.ts";
import { ApiError } from "../errors.ts";
import { parseLocalDev } from "./local.ts";
import type { Principal } from "./principal.ts";

/** The principal for a request, or null when it presents no credential at all. */
export async function authenticate(env: Env, req: Request): Promise<Principal | null> {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const scheme = header.split(" ", 1)[0] ?? "";
  switch (scheme.toLowerCase()) {
    case LOCALDEV_SCHEME:
      if (!allowsLocalDev(env)) throw new ApiError("unauthenticated", "LocalDev credentials work only in local mode", { reason: LOCALDEV_REFUSED });
      return parseLocalDev(header, req.headers);
    case "dba":
    case "bearer":
      throw new ApiError("unauthenticated", "devicebasedauth.org credentials are not accepted yet on this instance", { reason: "dba_not_configured" });
    default:
      throw new ApiError("unauthenticated", `unknown authorization scheme ${JSON.stringify(scheme)}`, { reason: "unknown_scheme" });
  }
}
