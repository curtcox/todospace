// The directory's operations (PLAN §7): organizations and who belongs to them, kept in D1
// (worker/src/directory). The runner has checked membership and roles for those naming an
// organization.
import { EXPORT_LIMITS, EXPORT_PLACES, HOUR_MS, IN_DIRECTORY, INVITATION_LIMITS, LIST_LIMITS, rolesGive, type OrganizationView, type PaymentReason } from "@todospace/spec";
import { aboutOrganization, countMadeBy, createOrganization, organizationsOf, payerOf, renameOrganization, setVisibility, type Joiner } from "../directory/organizations.ts";
import { accept, invite, openInvitations, revokeInvitation } from "../directory/invitations.ts";
import { changeOf, changesAfter, memberChanges } from "../directory/record.ts";
import { forgetPage, publicPage } from "../directory/public.ts";
import { deleteOrganization, deletedOf, erasedAt, requireNamed, restoreOrganization } from "../directory/deletion.ts";
import { members, removeMember, setCapabilities, setQueues, setRoles } from "../directory/members.ts";
import { holds, type Principal } from "../auth/principal.ts";
import { ApiError } from "../errors.ts";
import { requireRoom } from "../limits.ts";
import { placeIn, placeText } from "../page.ts";
import { eraseLater, orgHandler, revokeMember, show } from "./org.ts";
import type { HandlerOf, OpCtx } from "./types.ts";

/** Longer than a change to the directory takes. */
const SETTLED_MS = 3000;

const joiner = (p: Principal): Joiner => ({ id: p.member, kind: p.kind, displayName: p.displayName });

export const create_organization: HandlerOf<"create_organization"> = async (ctx, { name }) => {
  const { env, write, principal } = ctx;
  await requireRoom(env, "organizations", () => countMadeBy(env.DB, principal.member));
  return createOrganization(env.DB, write, { ...joiner(principal), pays: holds(principal, "admin:billing") }, name.trim(), changeOf(ctx));
};

export const update_organization: HandlerOf<"update_organization"> = async (ctx, { organization, name }) =>
  renameOrganization(ctx.env.DB, ctx.write, organization, ctx.principal.member, name.trim(), changeOf(ctx));

/** Tell the organization's object who may see it now. It asks the directory itself before it makes the page, so what is told in vain shows nothing. */
const shown = (ctx: OpCtx<Principal>, { id, visibility }: OrganizationView): Promise<void> =>
  show(ctx, id, visibility === "public" ? ctx.now : null).catch((e: unknown) => {
    console.error(`could not tell ${id} who may see it`, e);
  });

/** The object is told first, to make the page once the change is there, and again after it: so the page of one made public is always made. */
export const set_visibility: HandlerOf<"set_visibility"> = async (ctx, { organization, visibility, name }) => {
  const { env } = ctx;
  const forgotten = [];
  if (visibility === "public") {
    // Shown to everyone, and not to be taken back.
    await requireNamed(env.DB, organization, name?.trim() ?? "");
    if ((await payerOf(env.DB, organization)) === null) throw new ApiError("payment_required", `nobody pays for ${organization}, and being public costs it something: an owner can, with start_paying`, { reason: "no_payer" satisfies PaymentReason });
    await show(ctx, organization, ctx.now + SETTLED_MS);
  } else forgotten.push(forgetPage(env.DB, organization));
  const view = await setVisibility(env.DB, ctx.write, organization, ctx.principal.member, visibility, changeOf(ctx), forgotten);
  await shown(ctx, view);
  return view;
};

export const get_public_page: HandlerOf<"get_public_page"> = async ({ env }, { organization }) => publicPage(env.DB, organization);

/** The organization's object is told first when to erase it, and asks the directory then: so a deletion that was made is always finished. */
export const delete_organization: HandlerOf<"delete_organization"> = async (ctx, { organization, name }) => {
  const { DB } = ctx.env;
  await requireNamed(DB, organization, name.trim());
  await eraseLater(ctx, organization, erasedAt(ctx.now));
  return deleteOrganization(DB, ctx.write, organization, name.trim(), changeOf(ctx));
};

export const restore_organization: HandlerOf<"restore_organization"> = async (ctx, { organization }) => {
  const view = await restoreOrganization(ctx.env.DB, ctx.write, organization, ctx.principal.member, changeOf(ctx));
  await shown(ctx, view);
  return view;
};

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
