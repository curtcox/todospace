// The format of audit snapshots, checked against hashes that another program worked out (spec/vectors/audit.json).
import { expect, it } from "vitest";
import vectors from "../vectors/audit.json" with { type: "json" };
import { computeCid, hashAfter, readCid, snapshotText, validate, ORGANIZATION_EVENT } from "../src/index.ts";

it("hashes each event with the hash before it, and publishes nothing but the last", async () => {
  let hash = vectors.organization;
  for (const { event, hash: after } of vectors.events) {
    hash = await hashAfter(hash, validate(ORGANIZATION_EVENT, event).value);
    expect(hash).toBe(after);
  }
  expect(snapshotText(hash)).toBe(vectors.text);
  // Its link does not hold it, so it is published.
  expect(readCid(await computeCid(vectors.text))?.held).toBeNull();
});
