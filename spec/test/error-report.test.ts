// What a problem report says of an error: never its own words (spec/src/error-report.ts).
import { expect, it } from "vitest";
import { TodospaceError, errorForReport } from "../src/index.ts";

it("an error in a report has its kind, code and place, and not its message", () => {
  const e = new TypeError("no Pat Smith\n    at Pat (https://x.test/Smith.js:1:2)");
  e.stack = `TypeError: ${e.message}\n    at show (https://x.test/assets/index-abc.js?who=Pat:10:20)\n    at https://x.test/assets/index-abc.js:3:4\nPat`;
  expect(errorForReport(e)).toEqual({ name: "TypeError", message: "[message left out]", stack: "at show (index-abc.js:10:20)\nat anonymous (index-abc.js:3:4)" });
  const refused = errorForReport(new TodospaceError(503, { error: { code: "unavailable", message: "Pat", reason: "ledger_not_set_up" } }));
  expect(refused.message).toBe("HTTP 503 unavailable ledger_not_set_up");
  expect(errorForReport(new TodospaceError(400, { error: { code: "Pat Smith", message: "Pat", reason: "Pat Smith" } })).message).toBe("HTTP 400");
  expect(JSON.stringify([errorForReport("Pat Smith"), errorForReport({ message: "Pat" }), errorForReport(null)])).not.toContain("Pat");
});
