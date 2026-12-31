import { SIGN_IN_METHODS, audienceOf } from "@todospace/spec";
import { EVERYTHING, resourcesHeld, scopesHeld } from "../auth/principal.ts";
import { allowsLocalDev, namespaceOf, problemReportsOf } from "../env.ts";
import { issuerOf } from "../providers/dba.ts";
import type { HandlerOf } from "./types.ts";

export const whoami: HandlerOf<"whoami"> = async ({ principal: p }) => {
  const { all, online } = scopesHeld(p);
  return {
  id: p.id,
  member: p.member,
  kind: p.kind,
  display_name: p.displayName,
  scopes: all.sort(),
  limits: all.map((scope) => ({ scope, resources: resourcesHeld(p, scope) })).filter(({ resources }) => !resources.includes(EVERYTHING)),
  online_scopes: online.sort(),
  credential_id: p.credentialId,
  };
};

export const get_sign_in: HandlerOf<"get_sign_in"> = async ({ env }) => ({
  methods: allowsLocalDev(env) ? [...SIGN_IN_METHODS] : ["devicebasedauth"],
  issuer: issuerOf(env),
  audience: audienceOf(env.PUBLIC_URL),
  namespace: namespaceOf(env),
  problem_reports: problemReportsOf(env),
});
