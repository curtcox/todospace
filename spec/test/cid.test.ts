import { describe, expect, it } from "vitest";
import vectors from "../vectors/cid.json" with { type: "json" };
import { computeCid, verifyCid } from "../src/cid.ts";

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
});
