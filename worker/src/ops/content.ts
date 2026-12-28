// Publishing texts at HashBin (PLAN §8.8), with a key that an owner gave: tried first, and kept
// only sealed. The organization's object says whether a text may be published, and is charged for it, before it is.
import { CID_SCHEME, TEXT_MEDIA_TYPE, computeCid, contentUrl, readCid } from "@todospace/spec";
import { contentOf } from "../providers/index.ts";
import { seal, unseal } from "../sealed.ts";
import { iso } from "../time.ts";
import { noStore } from "../errors.ts";
import { callOf, objectOf, orgHandler } from "./org.ts";
import type { HandlerOf } from "./types.ts";

export const publish_content: HandlerOf<"publish_content"> = async (ctx, input) => {
  const allowed = await orgHandler("publish_content")(ctx, input);
  const { env, now } = ctx;
  const { organization, text, type = TEXT_MEDIA_TYPE } = input;
  const bytes = new TextEncoder().encode(text);
  const cid = await computeCid(bytes);
  const reply = { ...allowed, ref: CID_SCHEME + cid, bytes: bytes.length };
  if (readCid(cid)?.held !== null) return reply;
  const object = objectOf(env, organization);
  const store = await object.contentStore();
  if (store === null) throw noStore("an owner has just taken away the HashBin key: nothing was published");
  const { kept_until, microdollars } = await contentOf(env).publish(await unseal(env, organization, store.key_sealed), { cid, bytes, type: `${type}; charset=utf-8`, keep_months: store.keep_months, now });
  if (microdollars > 0) await object.notePublished(callOf(ctx, organization), cid, bytes.length);
  return { ...reply, url: contentUrl(cid), kept_until: iso(kept_until), microdollars };
};

export const set_content_store: HandlerOf<"set_content_store"> = async (ctx, { key, ...input }) => {
  if (key === undefined) return orgHandler("set_content_store")(ctx, input);
  await contentOf(ctx.env).tryKey(key);
  return orgHandler("set_content_store")(ctx, { ...input, key: await seal(ctx.env, input.organization, key) });
};
