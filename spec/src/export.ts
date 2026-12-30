// An organization's export (PLAN §8.9; PRINCIPLES §3.1.1): everything todospace holds for it, as one
// JSON document with a version. export_organization answers it a page at a time, each page being the
// same document with only some of the items in its lists, so joining the pages makes the whole.
// read-export.ts does that. spec/export.schema.json is its schema on its own, and docs/export.md says how to read it.
import { SERVICE_NAME } from "./about.ts";
import { AWAITED, MONTH, ORGANIZATION_ID, PREREQUISITE_ID, PRINCIPAL_ID, TASK_ID, idOf, ASK_STATUS } from "./fields.ts";
import { ALERT, ALERT_TOPIC_OR_NONE, ATTEMPT_FIELDS, BLOCKED_REPORTER, BUDGET_VIEW, CAPABILITY_VIEW, CONTENT_STORE_OR_NONE, DIGEST, EXTERNAL_ID, INVITATION_VIEW, LEASE_VIEW, MEMBER, MEMBER_CHANGE, NOTE_FIELDS, ORGANIZATION_EVENT, PAUSED, POLICY, QUEUE_VIEW, SNAPSHOT, TASK_DETAIL_FIELDS, WAKE_TOPIC_OR_NONE, payer, visibility } from "./replies.ts";
import { JSON_SCHEMA_DIALECT, keysOf, s, type Infer, type JsonSchema } from "./schema.ts";

/** The format's name and version. A list or a field may be added to a version; a change that would mislead a reader of it makes another. */
const FORMAT = { name: `${SERVICE_NAME}-export`, version: 1 } as const;

/** How many items a page holds. */
export const EXPORT_LIMITS = { default: 50, max: 1000 } as const;

/** What the organization's own object keeps, in the order it is read: the events last, so that they tell of what changed while the rest was read. */
const HELD_THERE = {
  queues: s.arr(QUEUE_VIEW, { description: "The queues declared" }),
  capabilities: s.arr(CAPABILITY_VIEW, { description: "The capabilities declared" }),
  policies: s.arr(POLICY, { description: "Every version of each kind of policy: the highest is in force, and a kind with none has the defaults" }),
  blocked_reporters: s.arr(BLOCKED_REPORTER, { description: "Those who may not report work, though the organization is public" }),
  tasks: s.arr(
    s.obj({
      ...TASK_DETAIL_FIELDS,
      starts: s.nullable(s.time(), { description: "For a repeating task, the start it was given; not_before also moves when it is to be tried again" }),
      updated_at: s.time(),
    }),
    { description: "Every task, finished ones too" },
  ),
  edges: s.arr(s.obj({ task: TASK_ID, after: PREREQUISITE_ID, via: s.nullable(TASK_ID, { description: "For what a part waits for because the task it is a part of does, that task; null for what it was said to wait for itself" }) }), {
    description: "What each task waits for: a task, or something in externals",
  }),
  externals: s.arr(s.obj({ id: EXTERNAL_ID, external: AWAITED, happened_at: s.nullable(s.time()) }), { description: "What tasks wait for outside the organization" }),
  notes: s.arr(s.obj({ task: TASK_ID, ...NOTE_FIELDS })),
  attempts: s.arr(s.obj({ task: TASK_ID, lease: idOf("lease", "The lease it was made on"), ...ATTEMPT_FIELDS }), { description: "Every attempt at every task" }),
  leases: s.arr(LEASE_VIEW, { description: "Who holds what now" }),
  workers: s.arr(s.obj({ worker: PRINCIPAL_ID, asked_at: s.time(), said: ASK_STATUS }), { description: "Everyone who has asked for work, and what they said of themselves last" }),
  alerts: s.arr(ALERT, { description: "Every alert, resolved ones too" }),
  digests: s.arr(DIGEST, { description: "The digests still kept, oldest first" }),
  budgets: s.arr(BUDGET_VIEW),
  spending: s.arr(
    s.obj({ month: MONTH, principal: s.str({ description: "The member whose calls it was for, or system" }), sku: s.str({ description: "What it was for: a name in the price list of its time" }), units: s.int({ minimum: 0 }), microdollars: s.int({ minimum: 0 }) }),
    { description: "What was spent, by calendar month (UTC)" },
  ),
  snapshots: s.arr(SNAPSHOT, { description: "The audit snapshots published, oldest first" }),
  events: s.arr(ORGANIZATION_EVENT, { description: "What happened, oldest first" }),
};
/** What the directory keeps, which is read after it. */
const HELD_IN_DIRECTORY = {
  members: s.arr(MEMBER),
  invitations: s.arr(INVITATION_VIEW, { description: "Those still open, without their codes" }),
  member_changes: s.arr(MEMBER_CHANGE, { description: "What was done to the organization, its members and its invitations, oldest first" }),
};
const ORGANIZATION = s.obj({ id: ORGANIZATION_ID, name: s.str(), visibility, created_by: PRINCIPAL_ID, created_at: s.time(), payer });

const FIELDS = {
  format: s.lit(FORMAT.name),
  version: s.lit(FORMAT.version),
  at: s.time({ description: "When reading it began" }),
  paused: PAUSED,
  alert_topic: ALERT_TOPIC_OR_NONE,
  wake_topic: WAKE_TOPIC_OR_NONE,
  content_store: CONTENT_STORE_OR_NONE,
  ...HELD_THERE,
  ...HELD_IN_DIRECTORY,
};
/** The whole document. */
export const EXPORT = s.obj({ ...FIELDS, organization: ORGANIZATION });
export type OrganizationExport = Infer<typeof EXPORT>;

/** One page of it, as export_organization answers. */
export const EXPORT_PAGE = s.obj({
  ...FIELDS,
  organization: s.nullable(ORGANIZATION, { description: "With the first of what the directory keeps, which comes last; null on other pages" }),
  next: s.nullable(s.str(), { description: "Pass as after for the next page; null on the last. To make the whole, join each list across the pages in order, and take the rest from the last page that has it, but at from the first" }),
});
export type ExportPage = Infer<typeof EXPORT_PAGE>;

/** The lists the organization's object keeps, in order. */
export const EXPORT_LISTS = keysOf(HELD_THERE);

/** A page with nothing in it yet. */
export const emptyPage = (at: string): ExportPage => ({
  format: FORMAT.name,
  version: FORMAT.version,
  at,
  paused: null,
  alert_topic: null,
  wake_topic: null,
  content_store: null,
  queues: [],
  capabilities: [],
  policies: [],
  blocked_reporters: [],
  tasks: [],
  edges: [],
  externals: [],
  notes: [],
  attempts: [],
  leases: [],
  workers: [],
  alerts: [],
  digests: [],
  budgets: [],
  spending: [],
  snapshots: [],
  events: [],
  members: [],
  invitations: [],
  member_changes: [],
  organization: null,
  next: null,
});

/** Where a page begins that has only what the directory keeps, after every list of the organization's object. */
export const IN_DIRECTORY = "member_changes" satisfies keyof typeof HELD_IN_DIRECTORY;
/** Where a page may begin. */
export const EXPORT_PLACES = [...EXPORT_LISTS, IN_DIRECTORY] as const;

/** Every list, in the order they are read. */
export const ALL_EXPORT_LISTS = [...EXPORT_LISTS, ...keysOf(HELD_IN_DIRECTORY)];

/** The document's schema on its own (spec/export.schema.json). */
export const exportJsonSchema = (): JsonSchema & Record<string, unknown> => ({ $schema: JSON_SCHEMA_DIALECT, $id: "urn:todospace:schemas:export", title: `An organization's export from ${SERVICE_NAME}, version ${String(FORMAT.version)}`, ...EXPORT });
