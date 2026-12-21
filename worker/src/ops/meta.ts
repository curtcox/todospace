import type { HandlerOf } from "./types.ts";

export const whoami: HandlerOf<"whoami"> = async ({ principal: p }) => ({
  id: p.id,
  kind: p.kind,
  display_name: p.displayName,
  scopes: [...p.scopes].sort(),
  credential_id: p.credentialId,
});
