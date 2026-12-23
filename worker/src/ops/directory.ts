// The directory's operations (PLAN §7): organizations and who belongs to them, kept in D1
// (worker/src/directory.ts). The runner has checked membership and roles for those naming an
// organization.
import { HOUR_MS, INVITATION_LIMITS, LIST_LIMITS, rolesGive } from "@todospace/spec";
import { accept, countMadeBy, createOrganization, invite, memberChanges, members, openInvitations, organizationsOf, removeMember, renameOrganization, revokeInvitation, setCapabilities, setQueues, setRoles, type Change, type Joiner } from "../directory.ts";
import type { Principal } from "../auth/principal.ts";
import { requireRoom } from "../limits.ts";
import { revokeMember } from "./org.ts";
import type { HandlerOf, OpCtx } from "./types.ts";

const joiner = (p: Principal): Joiner => ({ id: p.member, kind: p.kind, displayName: p.displayName });

/** Who is making the change, for its record. */
const changeOf = ({ principal, now }: OpCtx<Principal>): Change => ({ by: principal.id, credential: principal.credentialId, now });

export const create_organization: HandlerOf<"create_organization"> = async (ctx, { name }) => {
  const { env, write, principal } = ctx;
  await requireRoom(env, "organizations", () => countMadeBy(env.DB, principal.member));
  return createOrganization(env.DB, write, joiner(principal), name.trim(), changeOf(ctx));
};

export const update_organization: HandlerOf<"update_organization"> = async (ctx, { organization, name }) =>
  renameOrganization(ctx.env.DB, ctx.write, organization, ctx.principal.member, name.trim(), changeOf(ctx));

export const list_my_organizations: HandlerOf<"list_my_organizations"> = async ({ env, principal }) => ({ organizations: await organizationsOf(env.DB, principal) });

export const invite_member: HandlerOf<"invite_member"> = async (ctx, i) => {
  const { env, write, now } = ctx;
  await requireRoom(env, "invitations", async () => (await openInvitations(env.DB, i.organization, now)).length);
  return invite(env.DB, write, i.organization, { roles: i.roles, queues: i.queues ?? null, capabilities: i.capabilities ?? null }, now + (i.expires_in_h ?? INVITATION_LIMITS.default_h) * HOUR_MS, changeOf(ctx));
};

export const accept_invitation: HandlerOf<"accept_invitation"> = async (ctx, { code }) => accept(ctx.env.DB, ctx.write, code, joiner(ctx.principal), changeOf(ctx));

export const list_members: HandlerOf<"list_members"> = async ({ env }, { organization }) => ({ members: await members(env.DB, organization) });

export const list_member_changes: HandlerOf<"list_member_changes"> = async ({ env }, { organization, limit, before }) =>
  memberChanges(env.DB, organization, limit ?? LIST_LIMITS.default, before ?? null);

export const list_invitations: HandlerOf<"list_invitations"> = async ({ env, now }, { organization }) => ({ invitations: await openInvitations(env.DB, organization, now) });

export const revoke_invitation: HandlerOf<"revoke_invitation"> = async (ctx, { organization, invitation }) => revokeInvitation(ctx.env.DB, ctx.write, organization, invitation, changeOf(ctx));

export const set_member_roles: HandlerOf<"set_member_roles"> = async (ctx, { organization, principal, roles }) => {
  const member = await setRoles(ctx.env.DB, ctx.write, organization, principal, roles, changeOf(ctx));
  if (!rolesGive(member.roles, "work:ask")) await revokeMember(ctx, organization, principal);
  return member;
};

export const set_member_queues: HandlerOf<"set_member_queues"> = async (ctx, { organization, principal, queues }) => {
  const member = await setQueues(ctx.env.DB, ctx.write, organization, principal, queues ?? null, changeOf(ctx));
  await revokeMember(ctx, organization, principal, member);
  return member;
};

export const set_member_capabilities: HandlerOf<"set_member_capabilities"> = async (ctx, { organization, principal, capabilities }) => {
  const member = await setCapabilities(ctx.env.DB, ctx.write, organization, principal, capabilities ?? null, changeOf(ctx));
  await revokeMember(ctx, organization, principal, member);
  return member;
};

export const remove_member: HandlerOf<"remove_member"> = async (ctx, { organization, principal }) => {
  const removed = await removeMember(ctx.env.DB, ctx.write, organization, principal, changeOf(ctx));
  await revokeMember(ctx, organization, principal);
  return removed;
};
