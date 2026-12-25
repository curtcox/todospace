// The directory's operations (PLAN §7): organizations and who belongs to them, kept in D1
// (worker/src/directory). The runner has checked membership and roles for those naming an
// organization.
import { EXPORT_LIMITS, EXPORT_PLACES, HOUR_MS, IN_DIRECTORY, INVITATION_LIMITS, LIST_LIMITS, rolesGive } from "@todospace/spec";
import { aboutOrganization, countMadeBy, createOrganization, organizationsOf, renameOrganization, setVisibility, type Joiner } from "../directory/organizations.ts";
import { accept, invite, openInvitations, revokeInvitation } from "../directory/invitations.ts";
import { changeOf, changesAfter, memberChanges } from "../directory/record.ts";
import { deleteOrganization, deletedOf, erasedAt, requireNamed, restoreOrganization } from "../directory/deletion.ts";
import { members, removeMember, setCapabilities, setQueues, setRoles } from "../directory/members.ts";
import { holds, type Principal } from "../auth/principal.ts";
import { requireRoom } from "../limits.ts";
import { placeIn, placeText } from "../page.ts";
import { eraseLater, orgHandler, revokeMember } from "./org.ts";
import type { HandlerOf } from "./types.ts";

const joiner = (p: Principal): Joiner => ({ id: p.member, kind: p.kind, displayName: p.displayName });

export const create_organization: HandlerOf<"create_organization"> = async (ctx, { name }) => {
  const { env, write, principal } = ctx;
  await requireRoom(env, "organizations", () => countMadeBy(env.DB, principal.member));
  return createOrganization(env.DB, write, { ...joiner(principal), pays: holds(principal, "admin:billing") }, name.trim(), changeOf(ctx));
};

export const update_organization: HandlerOf<"update_organization"> = async (ctx, { organization, name }) =>
  renameOrganization(ctx.env.DB, ctx.write, organization, ctx.principal.member, name.trim(), changeOf(ctx));

export const set_visibility: HandlerOf<"set_visibility"> = async (ctx, { organization, visibility, name }) => {
  // Shown to everyone at once, and not to be taken back.
  if (visibility === "public") await requireNamed(ctx.env.DB, organization, name?.trim() ?? "");
  return setVisibility(ctx.env.DB, ctx.write, organization, ctx.principal.member, visibility, changeOf(ctx));
};

/** The organization's object is told first when to erase it, and asks the directory then: so a deletion that was made is always finished. */
export const delete_organization: HandlerOf<"delete_organization"> = async (ctx, { organization, name }) => {
  const { DB } = ctx.env;
  await requireNamed(DB, organization, name.trim());
  await eraseLater(ctx, organization, erasedAt(ctx.now));
  return deleteOrganization(DB, ctx.write, organization, name.trim(), changeOf(ctx));
};

export const restore_organization: HandlerOf<"restore_organization"> = async (ctx, { organization }) => restoreOrganization(ctx.env.DB, ctx.write, organization, ctx.principal.member, changeOf(ctx));

export const list_my_organizations: HandlerOf<"list_my_organizations"> = async ({ env, principal }) => {
  const [organizations, deleted] = await Promise.all([organizationsOf(env.DB, principal), deletedOf(env.DB, principal)]);
  return { organizations, deleted };
};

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

/** The organization's object answers its own lists, and is charged for every page; what the directory keeps is added once those are done. */
export const export_organization: HandlerOf<"export_organization"> = async (ctx, input) => {
  const page = await orgHandler("export_organization")(ctx, input);
  const place = page.next === null ? null : placeIn(EXPORT_PLACES, page.next);
  if (place?.list !== IN_DIRECTORY) return page;
  const { organization, limit = EXPORT_LIMITS.default } = input;
  const { DB } = ctx.env;
  const [seq] = place.key;
  const { changes, next } = await changesAfter(DB, organization, limit, Number(seq ?? 0));
  const more = { ...page, member_changes: changes, next: next === null ? null : placeText(IN_DIRECTORY, [next]) };
  if (seq !== undefined) return more;
  const [about, who, open] = await Promise.all([aboutOrganization(DB, organization), members(DB, organization), openInvitations(DB, organization, ctx.now)]);
  return { ...more, organization: about, members: who, invitations: open };
};
