// Publishing texts and files at HashBin (PLAN §8.8), with a key that an owner gave: tried first, and kept
// only sealed. The organization's object says whether something may be published, and is charged for it, before it is.
import { CID_SCHEME, FILE_MEDIA_TYPE, MOST, TEXT_MEDIA_TYPE, computeCid, contentUrl, decodeBytes, readCid, type InputOf } from "@todospace/spec";
import { contentOf } from "../providers/index.ts";
import { seal, unseal } from "../sealed.ts";
import { iso } from "../time.ts";
import { ApiError, noStore } from "../errors.ts";
import { callOf, objectOf, orgHandler } from "./org.ts";
import type { HandlerOf } from "./types.ts";

const wrong = (path: "text" | "file", message: string): ApiError => new ApiError("validation_failed", `${path} ${message}`, { problems: [{ path, message }] });

/** Whether bytes are UTF-8 text. */
function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** The bytes to publish, and what they are said to be. */
function contentIn({ text, file, type }: InputOf<"publish_content">): { bytes: Uint8Array; type: string } {
  const utf8 = (said: string) => `${said}; charset=utf-8`;
  if (text !== undefined) {
    if (file !== undefined) throw wrong("file", "is in place of text: give one of them");
    return { bytes: new TextEncoder().encode(text), type: utf8(type ?? TEXT_MEDIA_TYPE) };
  }
  if (file === undefined) throw wrong("text", "is required, or file");
  const bytes = decodeBytes(file);
  if (bytes === null) throw wrong("file", "is not well-formed Base64");
  if (bytes.length > MOST.file_bytes) throw wrong("file", `must have at most ${String(MOST.file_bytes)} bytes`);
  const said = type ?? FILE_MEDIA_TYPE;
  return { bytes, type: said.startsWith("text/") && isUtf8(bytes) ? utf8(said) : said };
}

export const publish_content: HandlerOf<"publish_content"> = async (ctx, input) => {
  const { bytes, type } = contentIn(input);
  const { organization } = input;
  // Its object need not be sent the content to say whether it may be published.
  const allowed = await orgHandler("publish_content")(ctx, { organization });
  const { env, now } = ctx;
  const cid = await computeCid(bytes);
  const reply = { ...allowed, ref: CID_SCHEME + cid, bytes: bytes.length };
  if (readCid(cid)?.held !== null) return reply;
  const object = objectOf(env, organization);
  const store = await object.contentStore();
  if (store === null) throw noStore("an owner has just taken away the HashBin key: nothing was published");
  const { kept_until, microdollars } = await contentOf(env).publish(await unseal(env, organization, store.key_sealed), { cid, bytes, type, keep_months: store.keep_months, now });
  if (microdollars > 0) await object.notePublished(callOf(ctx, organization), cid, bytes.length);
  return { ...reply, url: contentUrl(cid), kept_until: iso(kept_until), microdollars };
};

export const set_content_store: HandlerOf<"set_content_store"> = async (ctx, { key, ...input }) => {
  if (key === undefined) return orgHandler("set_content_store")(ctx, input);
  await contentOf(ctx.env).tryKey(key);
  return orgHandler("set_content_store")(ctx, { ...input, key: await seal(ctx.env, input.organization, key) });
};
