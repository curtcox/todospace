import { describe, expect, it } from "vitest";
import { SPEC_VERSION } from "../src/index.ts";

describe("spec", () => {
  it("has a version", () => {
    expect(SPEC_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
