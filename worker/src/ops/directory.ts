// The directory's operations (PLAN §7): organizations and who belongs to them, kept in D1
// (worker/src/directory.ts). The runner has checked membership and roles for those naming an
// organization.
import { INVITATION_LIMITS, rolesGive } from "@todospace/spec";
import { accept, countMadeBy, createOrganization, invite, members, openInvitations, organizationsOf, removeMember, revokeInvitation, setQueues, setRoles, type Joiner } from "../directory.ts";
import type { Principal } from "../auth/principal.ts";
import { requireRoom } from "../limits.ts";
import { HOUR_MS } from "../time.ts";
import { revokeMember } from "./org.ts";
import type { HandlerOf } from "./types.ts";

const joiner = (p: Principal): Joiner => ({ id: p.member, kind: p.kind, displayName: p.displayName });

export const create_organization: HandlerOf<"create_organization"> = async ({ env, write, principal, now }, { name }) => {
  await requireRoom(env, "organizations", () => countMadeBy(env.DB, principal.member));
  return createOrganization(env.DB, write, joiner(principal), name.trim(), now);
};

export const list_my_organizations: HandlerOf<"list_my_organizations"> = async ({ env, principal }) => ({ organizations: await organizationsOf(env.DB, principal) });

export const invite_member: HandlerOf<"invite_member"> = async ({ env, write, principal, now }, i) => {
  await requireRoom(env, "invitations", async () => (await openInvitations(env.DB, i.organization, now)).length);
  return invite(env.DB, write, i.organization, principal.id, i.roles, i.queues ?? null, now + (i.expires_in_h ?? INVITATION_LIMITS.default_h) * HOUR_MS, now);
};

export const accept_invitation: HandlerOf<"accept_invitation"> = async ({ env, write, principal, now }, { code }) => accept(env.DB, write, code, joiner(principal), now);

export const list_members: HandlerOf<"list_members"> = async ({ env }, { organization }) => ({ members: await members(env.DB, organization) });

export const list_invitations: HandlerOf<"list_invitations"> = async ({ env, now }, { organization }) => ({ invitations: await openInvitations(env.DB, organization, now) });

export const revoke_invitation: HandlerOf<"revoke_invitation"> = async ({ env, write, now }, { organization, invitation }) => revokeInvitation(env.DB, write, organization, invitation, now);

export const set_member_roles: HandlerOf<"set_member_roles"> = async (ctx, { organization, principal, roles }) => {
  const member = await setRoles(ctx.env.DB, ctx.write, organization, principal, roles);
  if (!rolesGive(member.roles, "work:ask")) await revokeMember(ctx, organization, principal);
  return member;
};

export const set_member_queues: HandlerOf<"set_member_queues"> = async (ctx, { organization, principal, queues }) => {
  const member = await setQueues(ctx.env.DB, ctx.write, organization, principal, queues ?? null);
  if (member.queues !== null) await revokeMember(ctx, organization, principal, member.queues);
  return member;
};

export const remove_member: HandlerOf<"remove_member"> = async (ctx, { organization, principal }) => {
  const removed = await removeMember(ctx.env.DB, ctx.write, organization, principal);
  await revokeMember(ctx, organization, principal);
  return removed;
};
