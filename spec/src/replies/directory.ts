// Organizations, their members and invitations, and the record of changes to them.
import { DIRECTORY_EVENT_TYPES, PRINCIPAL_KINDS, ROLES, VISIBILITIES } from "../actions.ts";
import { INVITATION_CODE_SCHEMA, INVITATION_ID, memberCapabilities, memberQueues, ORGANIZATION_ID, PRINCIPAL_ID } from "../fields.ts";
import { type Infer, s } from "../schema.ts";
import { nextBefore } from "./shared.ts";

/** A member's roles in one organization (PLAN §7). */
const roles = s.arr(s.enum(ROLES), { minItems: 1 });
/** The queues a member is limited to. */
const queues = s.nullable(memberQueues("Queues they may ask for work in and report work to; null for every queue"));
/** The capabilities a member is limited to. */
const capabilities = s.nullable(memberCapabilities("Capabilities they may offer when they ask for work; null for any"));

/** Who may see an organization. */
export const visibility = s.enum(VISIBILITIES, { description: "private: only its members may read its tasks and report to it. public: anyone may read a copy of its tasks, and anyone signed in may report to the queues opened for that, and pays for it themselves" });

/** An organization, as one of its members sees it: with the caller's own roles and limits. */
export const ORGANIZATION_VIEW = s.obj({ id: ORGANIZATION_ID, name: s.str(), visibility, roles, queues, capabilities, created_at: s.time() });
export type OrganizationView = Infer<typeof ORGANIZATION_VIEW>;

/** An organization that was deleted, and can still be brought back. */
export const DELETED_ORGANIZATION = s.obj({
  id: ORGANIZATION_ID,
  name: s.str(),
  deleted_at: s.time(),
  deleted_by: PRINCIPAL_ID,
  erased_at: s.time({ description: "When everything it holds is erased for good. Until then restore_organization brings it back, and export_organization answers all of it" }),
});
export type DeletedOrganization = Infer<typeof DELETED_ORGANIZATION>;

export const MY_ORGANIZATIONS_REPLY = s.obj({ organizations: s.arr(ORGANIZATION_VIEW), deleted: s.arr(DELETED_ORGANIZATION, { description: "Those you own that were deleted and are not yet erased" }) });

export const INVITATION_REPLY = s.obj({
  id: INVITATION_ID,
  code: { ...INVITATION_CODE_SCHEMA, description: "Shown only now: pass it to the one you invite, who accepts it with accept_invitation" },
  roles,
  queues,
  capabilities,
  expires_at: s.time(),
});

/** One member of an organization. */
export const MEMBER = s.obj({ principal: PRINCIPAL_ID, display_name: s.str(), kind: s.enum(PRINCIPAL_KINDS), roles, queues, capabilities, joined_at: s.time() });
export type Member = Infer<typeof MEMBER>;

export const MEMBERS_REPLY = s.obj({ members: s.arr(MEMBER) });

export const REMOVE_MEMBER_REPLY = s.obj({ removed: PRINCIPAL_ID });

/** An invitation not yet accepted, as owners see it: never its code. */
export const INVITATION_VIEW = s.obj({ id: INVITATION_ID, roles, queues, capabilities, created_by: PRINCIPAL_ID, created_at: s.time(), expires_at: s.time() });

export const INVITATIONS_REPLY = s.obj({ invitations: s.arr(INVITATION_VIEW) });

export const REVOKE_INVITATION_REPLY = s.obj({ revoked: INVITATION_ID });

/** One change to an organization, its members or its invitations, with what it set. */
export const MEMBER_CHANGE = s.obj({
  seq: s.int({ minimum: 1 }),
  at: s.time(),
  actor: { ...PRINCIPAL_ID, description: "Who made the change" },
  credential: s.str({ description: "The id of the credential it was made with" }),
  type: s.enum(DIRECTORY_EVENT_TYPES),
  subject: s.str({ description: "The member, invitation or organization changed" }),
  "name?": s.str({ description: "What the organization was called from then on" }),
  "visibility?": visibility,
  "roles?": roles,
  "queues?": queues,
  "capabilities?": capabilities,
  "invitation?": { ...INVITATION_ID, description: "The invitation they joined with" },
  "expires_at?": s.time({ description: "When the invitation's code stops working" }),
});

export type MemberChange = Infer<typeof MEMBER_CHANGE>;

export const MEMBER_CHANGES_REPLY = s.obj({
  changes: s.arr(MEMBER_CHANGE),
  next: nextBefore(s.int({ minimum: 1 })),
});
