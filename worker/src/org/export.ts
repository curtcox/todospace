// export_organization (PLAN §8.9): every list the organization's object keeps, a page at a time, in
// the order spec/src/export.ts has them. The Worker adds what the directory keeps
// (worker/src/ops/directory.ts). A table or column left out of it is listed, with why, in
// worker/test/org/export.test.ts, which fails when one is neither exported nor listed.
import { EXPORT_LIMITS, EXPORT_LISTS, EXPORT_PLACES, IN_DIRECTORY, emptyPage, type ExportPage, type InputOf, type ReplyOf, type SettingsKind } from "@todospace/spec";
import { placeIn, placeText, wrongPlace, type Key } from "../page.ts";
import { EVENT_COLUMNS } from "../stored.ts";
import { iso, isoOrNull } from "../time.ts";
import { sentTo } from "./alert-topic.ts";
import { ALERT_COLUMNS, toAlert, type AlertRow } from "./alerts.ts";
import { SNAPSHOT_COLUMNS, toSnapshot, type SnapshotRow } from "./audit.ts";
import { getContentStore } from "./content.ts";
import type { OrgCall, OrgDb } from "./db.ts";
import { BLOCKED_COLUMNS, toBlocked, type BlockedRow } from "./outsiders.ts";
import { toDigest, type DigestRow } from "./digest.ts";
import { toEvent, type EventRow } from "./events.ts";
import { ATTEMPT_COLUMNS, NOTE_COLUMNS, toAttempt, toNote, type AttemptRow, type NoteRow } from "./notes.ts";
import { pausedNow } from "./pause.ts";
import { POLICY_COLUMNS, toPolicy, type PolicyRow } from "./policies.ts";
import { QUEUE_COLUMNS, toQueue, type QueueRow } from "./queues.ts";
import { EVERYONE } from "./money/budgets.ts";
import { LEASE_COLUMNS, TASK_COLUMNS, toCounted, toLease, type LeaseRow, type TaskRow } from "./views.ts";
import { getWakeTopic } from "./wake-topic.ts";
import { CAPABILITY_COLUMNS, toCapability, type CapabilityRow } from "./vocabulary.ts";
import { saidIn, type WorkerRow } from "./workers.ts";

/** Once a page has this many characters it takes no more, so that long texts do not make one too large to send. */
const PAGE_CHARACTERS = 1_000_000;

type ExportList = (typeof EXPORT_LISTS)[number];
type Item<L extends ExportList> = ExportPage[L][number];
type Row = Record<string, SqlStorageValue>;

/** One list: the rows after a key, in the key's order, and what each is shown as. */
interface Source<T> {
  /** The key before the first. */
  start: Key;
  /** From the table that has the list's name. */
  read: (table: ExportList, db: OrgDb, call: OrgCall, after: Key, limit: number) => Iterable<{ key: Key; item: T }>;
}

/** How many rows are read at once: a page of the export may end after any, when its texts are long. */
const READ_AT_ONCE = 32;

/** Up to `limit` items after a key, read a few at a time, each time from the last. */
function* inPages<T>(after: Key, limit: number, read: (after: Key, size: number) => { key: Key; item: T }[]): Iterable<{ key: Key; item: T }> {
  let from = after;
  for (let left = limit; left > 0; left -= READ_AT_ONCE) {
    const size = Math.min(left, READ_AT_ONCE);
    const page = read(from, size);
    yield* page;
    const last = page.at(-1);
    if (last === undefined || page.length < size) return;
    from = last.key;
  }
}

/** A row with its rowid. */
type Placed<R extends Row> = R & { place: number };

/** Rows in the order they were made. Those made while an export is read are met at its end. */
const byRowid = <R extends Placed<Row>, T>(columns: string, show: (row: Omit<R, "place">, call: OrgCall) => T, joined = "", rowid = "rowid"): Source<T> => ({
  start: [0],
  *read(table, db, call, after, limit) {
    yield* inPages(after, limit, (from, size) =>
      db.all<R>(`SELECT ${rowid} AS place, ${columns} FROM ${table} ${joined} WHERE ${rowid} > ? ORDER BY ${rowid} LIMIT ?`, ...from, size).map(({ place, ...row }) => ({ key: [place], item: show(row, call) })),
    );
  },
});

/** Rows of a table that has no rowid, in the order of its key. */
const byKey = <R extends Row, T>(columns: string, key: readonly (keyof R & string)[], show: (row: R) => T): Source<T> => ({
  start: key.map(() => ""),
  *read(table, db, _call, after, limit) {
    const names = key.join(", ");
    yield* inPages(after, limit, (from, size) =>
      db.all<R>(`SELECT ${columns} FROM ${table} WHERE (${names}) > (${key.map(() => "?").join(", ")}) ORDER BY ${names} LIMIT ?`, ...from, size).map((row) => ({ key: key.map((k) => String(row[k])), item: show(row) })),
    );
  },
});

const SOURCES: { [L in ExportList]: Source<Item<L>> } = {
  queues: byKey<QueueRow, Item<"queues">>(QUEUE_COLUMNS, ["name"], toQueue),
  capabilities: byKey<CapabilityRow, Item<"capabilities">>(CAPABILITY_COLUMNS, ["name"], toCapability),
  policies: byRowid<Placed<PolicyRow & { kind: SettingsKind }>, Item<"policies">>(`kind, ${POLICY_COLUMNS}`, (r) => toPolicy(r.kind, r)),
  blocked_reporters: byKey<BlockedRow, Item<"blocked_reporters">>(BLOCKED_COLUMNS, ["reporter"], toBlocked),
  tasks: byRowid<Placed<TaskRow & { starts: number | null; updated_at: number }>, Item<"tasks">>(`${TASK_COLUMNS}, starts, updated_at`, (r, call) => ({ ...toCounted(r, call.now), starts: isoOrNull(r.starts), updated_at: iso(r.updated_at) })),
  edges: byRowid<Placed<Item<"edges">>, Item<"edges">>("task_id AS task, after_id AS after, via", (r) => r),
  externals: byKey<{ id: string; source: string; external_id: string; happened_at: number | null }, Item<"externals">>("id, source, external_id, happened_at", ["id"], (x) => ({
    id: x.id,
    external: { source: x.source, id: x.external_id },
    happened_at: isoOrNull(x.happened_at),
  })),
  notes: byRowid<Placed<NoteRow & { task: string }>, Item<"notes">>(`task_id AS task, ${NOTE_COLUMNS}`, (r) => ({ task: r.task, ...toNote(r) })),
  attempts: byRowid<Placed<AttemptRow & { task: string; lease: string }>, Item<"attempts">>(`task_id AS task, lease_id AS lease, ${ATTEMPT_COLUMNS}`, ({ task, lease, ...r }) => ({ task, lease, ...toAttempt(r, task) })),
  leases: byRowid<Placed<LeaseRow>, Item<"leases">>(LEASE_COLUMNS, toLease, "l CROSS JOIN tasks t ON t.id = l.task_id", "l.rowid"),
  workers: byKey<WorkerRow, Item<"workers">>("worker, asked_at, status_json", ["worker"], (r) => ({ worker: r.worker, asked_at: iso(r.asked_at), said: saidIn(r.status_json) })),
  alerts: byRowid<Placed<AlertRow>, Item<"alerts">>(ALERT_COLUMNS, toAlert),
  digests: byRowid<Placed<DigestRow>, Item<"digests">>("at, digest_json", toDigest),
  budgets: byRowid<Placed<{ whose: string; monthly: number }>, Item<"budgets">>("whose, monthly", (b) => ({ principal: b.whose === EVERYONE ? null : b.whose, monthly_microdollars: b.monthly })),
  spending: byKey<{ month: string; member: string; sku: string; units: number; microdollars: number }, Item<"spending">>("month, member, sku, units, microdollars", ["month", "member", "sku"], ({ member, ...r }) => ({ ...r, principal: member })),
  snapshots: byRowid<Placed<SnapshotRow>, Item<"snapshots">>(SNAPSHOT_COLUMNS, toSnapshot),
  events: byRowid<Placed<EventRow>, Item<"events">>(EVENT_COLUMNS, toEvent),
};

/** What is still to go on a page. */
interface Room {
  items: number;
  characters: number;
}

/** Add what there is room for of one list to its page. Answers the key to go on from, or null if that was all. */
function fill<L extends ExportList>(db: OrgDb, call: OrgCall, page: { [K in L]: Item<K>[] }, list: L, after: Key | null, room: Room): Key | null {
  const source: Source<Item<L>> = SOURCES[list];
  const { start } = source;
  let last = after ?? start;
  if (last.length !== start.length || last.some((k, i) => typeof k !== typeof start[i])) throw wrongPlace();
  // One more than there is room for says whether there are more.
  for (const { key, item } of source.read(list, db, call, last, room.items + 1)) {
    if (room.items === 0 || room.characters <= 0) return last;
    page[list].push(item);
    room.items--;
    room.characters -= JSON.stringify(item).length;
    last = key;
  }
  return null;
}

/** export_organization, as far as the organization's object can: its last page's next is where the directory's begin. */
export function exportLists(db: OrgDb, call: OrgCall, { limit = EXPORT_LIMITS.default, after }: InputOf<"export_organization">): ReplyOf<"export_organization"> {
  const page = { ...emptyPage(iso(call.now)), paused: pausedNow(db), alert_topic: sentTo(db), wake_topic: getWakeTopic(db).sent_to, content_store: getContentStore(db).store };
  const from = after === undefined ? null : placeIn(EXPORT_PLACES, after);
  if (after !== undefined && from?.list === IN_DIRECTORY) {
    if (from.key.length > 1 || typeof from.key[0] === "string") throw wrongPlace();
    return { ...page, next: after };
  }
  const room = { items: limit, characters: PAGE_CHARACTERS };
  for (const list of EXPORT_LISTS.slice(from === null ? 0 : EXPORT_LISTS.findIndex((l) => l === from.list))) {
    const key = fill(db, call, page, list, from?.list === list && from.key.length > 0 ? from.key : null, room);
    if (key !== null) return { ...page, next: placeText(list, key) };
  }
  return { ...page, next: placeText(IN_DIRECTORY, []) };
}
