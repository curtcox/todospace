import { SIGN_IN_METHODS, audienceOf } from "@todospace/spec";
import { EVERYTHING } from "../auth/principal.ts";
import { allowsLocalDev } from "../env.ts";
import { issuerOf } from "../providers/dba.ts";
import type { HandlerOf } from "./types.ts";

export const whoami: HandlerOf<"whoami"> = async ({ principal: p }) => ({
  id: p.id,
  member: p.member,
  kind: p.kind,
  display_name: p.displayName,
  scopes: [...p.grants.keys()].sort(),
  limits: [...p.grants].filter(([, resources]) => !resources.includes(EVERYTHING)).map(([scope, resources]) => ({ scope, resources: [...resources] })),
  credential_id: p.credentialId,
});

export const get_sign_in: HandlerOf<"get_sign_in"> = async ({ env }) => ({
  methods: allowsLocalDev(env) ? [...SIGN_IN_METHODS] : ["devicebasedauth"],
  issuer: issuerOf(env),
  audience: audienceOf(env.PUBLIC_URL),
});
