// An export put where anyone can fetch it and only whoever has its key can read it (PLAN §8.8, §8.9;
// docs/export.md): packed, then encrypted here with a key made for it alone (AES-256-GCM), so that
// neither todospace nor HashBin is given a word of it. It is one object, whose CID is its link. One too
// large to be published at once goes in pieces, and the object that has the link lists them, encrypted too.
import { gunzipSync, gzipSync } from "node:zlib";
import { BASE64, CID_SCHEME, CIPHER, FILE_MEDIA_TYPE, MOST, SERVICE_NAME, computeCid, contentUrl, decodeBytes, encodeBytes, parseJson, problemsText, readCid, s, validate, verifyCid, type Infer, type TodospaceClient } from "@todospace/spec";

const FORMAT = `${SERVICE_NAME}-sealed-export`;
/** What an object holds, which its first bytes say, and which is authenticated with the rest. */
type Kind = "whole" | "index" | "piece";
const headOf = (kind: Kind): Uint8Array<ArrayBuffer> => new TextEncoder().encode(`${FORMAT} 1 ${kind}\n`);
const [KEY_BYTES, IV_BYTES, TAG_BYTES] = [32, 12, 16];

/** What opens a published export: all that is needed, so it is kept as a password is. */
const EXPORT_KEY = s.obj({ format: s.lit(`${SERVICE_NAME}-export-key`), version: s.lit(1), link: s.str(), key: s.str() });
export type ExportKey = Infer<typeof EXPORT_KEY>;

/** What a key file says. */
export function readExportKey(text: string): ExportKey {
  const { value, problems } = validate(EXPORT_KEY, parseJson(text));
  if (problems.length > 0) throw new Error(`not the key of a published export: ${problemsText(problems)}`);
  return value;
}

const algorithm = (iv: Uint8Array<ArrayBuffer>, kind: Kind) => ({ name: CIPHER, iv, additionalData: headOf(kind) });
const importKey = (bytes: Uint8Array): Promise<CryptoKey> => crypto.subtle.importKey("raw", new Uint8Array(bytes), CIPHER, false, ["encrypt", "decrypt"]);

async function seal(key: CryptoKey, kind: Kind, plain: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  return Buffer.concat([headOf(kind), iv, new Uint8Array(await crypto.subtle.encrypt(algorithm(iv, kind), key, new Uint8Array(plain)))]);
}

/** What an object holds, if it is of one of these kinds. */
async function unseal<K extends Kind>(key: CryptoKey, kinds: readonly K[], object: Uint8Array): Promise<{ kind: K; plain: Uint8Array }> {
  const kind = kinds.find((k) => Buffer.from(object).indexOf(headOf(k)) === 0);
  if (kind === undefined) throw new Error("what the link leads to is not an export published by this command");
  const sealed = new Uint8Array(object.subarray(headOf(kind).length));
  const plain = await crypto.subtle.decrypt(algorithm(sealed.slice(0, IV_BYTES), kind), key, sealed.slice(IV_BYTES)).catch(() => null);
  if (plain === null) throw new Error("the key does not open it");
  return { kind, plain: new Uint8Array(plain) };
}

/** A text encrypted with a new key: the objects to publish, the one its link names last, and what opens it. */
export async function sealExport(text: string, most: number = MOST.file_bytes): Promise<{ objects: Uint8Array[]; key: ExportKey }> {
  const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const key = await importKey(bytes);
  const packed = gzipSync(text);
  const room = most - headOf("piece").length - IV_BYTES - TAG_BYTES;
  const objects: Uint8Array[] = [];
  if (packed.length <= room) objects.push(await seal(key, "whole", packed));
  else {
    for (let at = 0; at < packed.length; at += room) objects.push(await seal(key, "piece", packed.subarray(at, at + room)));
    const pieces = await Promise.all(objects.map((o) => computeCid(o)));
    objects.push(await seal(key, "index", new TextEncoder().encode(JSON.stringify(pieces))));
  }
  const last = objects.at(-1) ?? new Uint8Array();
  if (last.length > most) throw new Error("the export is too large to publish");
  return { objects, key: { format: `${SERVICE_NAME}-export-key`, version: 1, link: CID_SCHEME + (await computeCid(last)), key: encodeBytes(bytes) } };
}

/** Publish what sealExport made: until when all of it is kept, and what it cost the HashBin account. */
export async function publishSealed(client: TodospaceClient, organization: string, objects: readonly Uint8Array[]): Promise<{ kept_until: string | null; microdollars: number }> {
  let [kept_until, microdollars]: [string | null, number] = [null, 0];
  for (const object of objects) {
    const reply = await client.call("publish_content", { organization, file: encodeBytes(object), type: FILE_MEDIA_TYPE });
    if (reply.ref !== CID_SCHEME + (await computeCid(object))) throw new Error("the instance published something other than what it was sent");
    if (reply.kept_until !== null && (kept_until === null || reply.kept_until < kept_until)) kept_until = reply.kept_until;
    microdollars += reply.microdollars;
  }
  return { kept_until, microdollars };
}

/** The bytes a CID names, from where anyone may read them. */
async function fetched(link: string, get: typeof fetch): Promise<Uint8Array> {
  const named = readCid(link);
  if (named === null) throw new Error(`${link} is not a link to published content`);
  if (named.bytes > MOST.file_bytes) throw new Error(`${link} is larger than anything this command publishes`);
  const url = contentUrl(named.cid);
  const res = await get(url);
  if (!res.ok) throw new Error(`${url} answered HTTP ${String(res.status)}${res.status === 404 ? ": it may be past the time it was paid for" : ""}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!(await verifyCid(named.cid, bytes))) throw new Error(`${url} answered something other than what the link names`);
  return bytes;
}

const PIECES = s.arr(s.str(), { minItems: 1 });

/** The text that was published, with its key and nothing else: no account, and no instance. */
export async function openExport({ link, key: encoded }: ExportKey, get: typeof fetch): Promise<string> {
  const bytes = decodeBytes(encoded);
  if (bytes?.length !== KEY_BYTES) throw new Error(`the key is not ${String(KEY_BYTES)} bytes in ${BASE64}`);
  const key = await importKey(bytes);
  const { kind, plain } = await unseal(key, ["whole", "index"], await fetched(link, get));
  if (kind === "whole") return gunzipSync(plain).toString("utf8");
  const { value: pieces, problems } = validate(PIECES, parseJson(new TextDecoder().decode(plain)));
  if (problems.length > 0) throw new Error(`its list of pieces can't be read: ${problemsText(problems)}`);
  const parts: Uint8Array[] = [];
  for (const piece of pieces) parts.push((await unseal(key, ["piece"], await fetched(piece, get))).plain);
  return gunzipSync(Buffer.concat(parts)).toString("utf8");
}
