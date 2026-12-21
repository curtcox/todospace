// The directory's operations (PLAN §7): organizations and who belongs to them, kept in D1
// (worker/src/directory.ts). The runner has checked membership and roles for those naming an
// organization.
import { INVITATION_LIMITS } from "@todospace/spec";
import { accept, createOrganization, invite, members, myOrganizations, type Joiner } from "../directory.ts";
import type { Principal } from "../auth/principal.ts";
import type { HandlerOf } from "./types.ts";

const HOUR_MS = 3_600_000;
const joiner = (p: Principal): Joiner => ({ id: p.id, kind: p.kind, displayName: p.displayName });

export const create_organization: HandlerOf<"create_organization"> = async ({ env, principal, now }, { name }) => createOrganization(env.DB, joiner(principal), name.trim(), now);

export const list_my_organizations: HandlerOf<"list_my_organizations"> = async ({ env, principal }) => ({ organizations: await myOrganizations(env.DB, principal.id) });

export const invite_member: HandlerOf<"invite_member"> = async ({ env, principal, now }, i) =>
  invite(env.DB, i.organization, principal.id, i.roles, now + (i.expires_in_h ?? INVITATION_LIMITS.default_h) * HOUR_MS, now);

export const accept_invitation: HandlerOf<"accept_invitation"> = async ({ env, principal, now }, { code }) => accept(env.DB, code, joiner(principal), now);

export const list_members: HandlerOf<"list_members"> = async ({ env }, { organization }) => ({ members: await members(env.DB, organization) });
