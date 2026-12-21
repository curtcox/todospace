// Lease rules against the vectors any implementation must meet (spec/vectors/leases.json).
import { describe, expect, it } from "vitest";
import vectors from "@todospace/spec/vectors/leases.json" with { type: "json" };
import { LEASE_POLICY_DEFAULTS } from "@todospace/spec";
import { expired, leaseTerms, refuseLease, retryDelay_s } from "../src/analysis/leases.ts";

describe("lease vectors", () => {
  it("state the defaults spec declares", () => {
    expect(vectors.defaults).toEqual(LEASE_POLICY_DEFAULTS);
  });
  for (const v of vectors.terms)
    it(`terms: ${v.name}`, () => {
      expect(leaseTerms(v.est, { ...vectors.defaults, ...v.policy })).toEqual({ ttl_s: v.ttl_s, heartbeat_every_s: v.heartbeat_every_s });
    });
  for (const v of vectors.refusals)
    it(`refusals: ${v.name}`, () => {
      expect(refuseLease(v.lease, v.call, v.now)).toBe(v.refusal);
    });
  for (const v of vectors.expiry)
    it(`expiry: ${v.name}`, () => {
      expect(expired(v.leases, v.now).map((l) => l.id)).toEqual(v.expired);
    });
  it("backoff", () => {
    for (const v of vectors.backoff) expect(retryDelay_s(v.n, vectors.defaults), `n = ${v.n}`).toBe(v.delay_s);
  });
});
