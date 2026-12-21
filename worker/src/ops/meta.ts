import { ApiError } from "../errors.ts";
import type { Handler } from "./types.ts";

export const whoami: Handler = async (ctx) => {
  const p = ctx.principal;
  if (!p) throw new ApiError("unauthenticated", "sign in to see who you are");
  return { id: p.id, kind: p.kind, display_name: p.displayName, scopes: [...p.scopes].sort(), credential_id: p.credentialId };
};
