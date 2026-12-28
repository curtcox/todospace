import { describe, expect, it } from "vitest";
import vectors from "../vectors/cid.json" with { type: "json" };
import { computeCid, readCid, textHeld, verifyCid } from "../src/cid.ts";

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe("256t CIDs", () => {
  for (const v of vectors.vectors) {
    it(`computes ${v.cid.slice(0, 20)}…`, async () => {
      expect(await computeCid(bytes(v.base64))).toBe(v.cid);
      expect(await verifyCid(v.cid, bytes(v.base64))).toBe(true);
    });
  }

  it("rejects changed bytes", async () => {
    expect(await verifyCid(vectors.vectors[2]!.cid, "something else, long enough to be hashed rather than inlined in the id")).toBe(false);
  });

  it("reads each alone, and as a link with what kind of file it is", async () => {
    for (const v of vectors.vectors) {
      const [content, read] = [bytes(v.base64), readCid(v.cid)];
      expect(read).toEqual({ cid: v.cid, bytes: content.length, held: content.length <= 64 ? content : null });
      for (const link of [`t256:${v.cid}`, `T256:${v.cid}.txt`, `${v.cid}.tar.gz`]) expect(readCid(link), link).toEqual(read);
    }
    expect(textHeld(await computeCid("port 8443\n"))).toBe("port 8443\n");
    for (const none of [await computeCid(""), await computeCid(new Uint8Array([255, 254])), await computeCid("a\u0007"), await computeCid("x".repeat(65))]) expect(textHeld(none)).toBeNull();
  });

  it("takes nothing for one that is cut short, too long, or written otherwise", async () => {
    const [short, long] = [await computeCid("hello"), await computeCid("x".repeat(100))];
    for (const link of [short.slice(0, -1), `${short}A`, long.slice(0, -1), `${long}A`, `${long.slice(0, -1)}B`, `t256://${short}`, `t256:${short}.`, `${short} `, "", "AAAA", "https://example.com/x"]) expect(readCid(link), link).toBeNull();
  });
});
