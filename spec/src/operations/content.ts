// Putting what is too long for a report where a link leads to it (PLAN §8.8). One area of the operation list (spec/src/operations.ts).
import { BASE64, encodedLength } from "../base64.ts";
import { MOST } from "../limits.ts";
import { CONTENT_STORE_REPLY, PUBLISH_CONTENT_REPLY } from "../replies.ts";
import { s } from "../schema.ts";
import { PRINTABLE } from "../wire.ts";
import { op, organization, FREE, READ, WRITE } from "./shared.ts";

const STORE_PATH = "/v1/organizations/{organization}/content-store";
/** For how many months HashBin keeps something: what an owner may say, and what goes unsaid. */
export const KEPT_MONTHS = { default: 12, max: 120 } as const;

export const CONTENT_OPERATIONS = [
  op({
    name: "publish_content",
    method: "POST",
    path: "/v1/organizations/{organization}/content",
    summary: "Put a text or a file at HashBin, where anyone who has its link can read it, and answer the link: for what came of a task and is too long for its result, or is no text, such as a screenshot. Give one of text and file. Give the link as evidence (kind cid) in report_done, finish_task or add_note. It can't be taken back, so nothing private. Only where an owner has set a HashBin key, whose account pays. The same content again answers the same link",
    scope: "work:report",
    input: s.obj({
      organization,
      "text?": s.str({ minLength: 1, maxLength: MOST.content_bytes, description: `At most ${String(MOST.content_bytes / 1024)} KiB` }),
      "file?": s.str({ minLength: 2, maxLength: encodedLength(MOST.file_bytes), pattern: "^[A-Za-z0-9+/]+={0,2}$", contentEncoding: BASE64, description: `In place of text, a file's bytes in Base64: at most ${String(MOST.file_bytes / 1024 / 1024)} MiB of them` }),
      "type?": s.str({ maxLength: 100, pattern: "^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$", description: "Its media type, such as text/markdown or image/png. Unless given, text/plain for a text and application/octet-stream for a file" }),
    }),
    reply: PUBLISH_CONTENT_REPLY,
    repeatable: true,
    runsIn: "organization",
    charge: WRITE,
    tags: ["work"],
  }),
  op({
    name: "get_content_store",
    method: "GET",
    path: STORE_PATH,
    summary: "Whether publish_content works here, for how long what it publishes is kept, and the latest audit snapshot",
    scope: "tasks:read",
    input: s.obj({ organization }),
    reply: CONTENT_STORE_REPLY,
    runsIn: "organization",
    charge: READ,
    tags: ["manage"],
    readOnly: true,
  }),
  op({
    name: "set_content_store",
    method: "PUT",
    path: STORE_PATH,
    summary: "Let the organization's members publish texts and files at HashBin (publish_content), with an API key of yours there, whose account pays, and say whether audit snapshots are published with it. Tries the key at once, which costs nothing",
    scope: "admin:policies",
    input: s.obj({
      organization,
      "key?": s.str({ minLength: 1, maxLength: 1000, pattern: PRINTABLE, description: "A HashBin API key with the scope content:write and no more, and a monthly spending limit. The command `todospace hashbin-key` makes one and sets it, for an owner who approves it, with neither website. Kept encrypted, and never shown. Left out, the one there is" }),
      "keep_months?": s.int({ minimum: 1, maximum: KEPT_MONTHS.max, description: `For how many months to keep each, paid for when it is published; default ${String(KEPT_MONTHS.default)}` }),
      "snapshots?": s.bool({ description: "Whether the daily run (system_run) also publishes an audit snapshot when there are new events: only a hash of them all, by which someone with an export can tell later that none was changed. Left out, as it was; off at first" }),
    }),
    reply: CONTENT_STORE_REPLY,
    links: { get_content_store: {}, remove_content_store: {} },
    repeatable: true,
    runsIn: "organization",
    charge: WRITE,
    tags: ["admin"],
  }),
  op({
    name: "remove_content_store",
    method: "DELETE",
    path: STORE_PATH,
    summary: "Publish nothing more, and forget the key. What was published stays at HashBin for as long as it was paid for",
    scope: "admin:policies",
    input: s.obj({ organization }),
    reply: CONTENT_STORE_REPLY,
    repeatable: true,
    runsIn: "organization",
    free: FREE.owner,
    tags: ["admin"],
  }),
] as const;
