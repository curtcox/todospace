import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { join } from "node:path";
import { describe, it } from "vitest";
import todospace from "../eslint/rules.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const at = (file: string) => join(process.cwd(), file);

tester.run("table-owner", todospace.rules["table-owner"], {
  valid: [
    { code: `db.prepare("SELECT * FROM dev_ledger")`, filename: at("worker/src/providers/local.ts"), options: [{ dev_ledger: "worker/src/providers/local.ts" }] },
    { code: `import { x } from "./idempotency.ts"; describe("idempotency", () => {});`, filename: at("worker/src/run.ts"), options: [{ idempotency: "worker/src/idempotency.ts" }] },
    { code: "db.prepare(`DELETE FROM ${t}`)", filename: at("worker/test/setup.ts"), options: [{ dev_ledger: "worker/src/providers/local.ts" }] },
    { code: `sql.exec("SELECT id FROM tasks")`, filename: at("worker/src/org/ask.ts"), options: [{ tasks: ["worker/src/org/", "worker/test/org.test.ts"] }] },
    { code: `sql.exec("SELECT id FROM tasks")`, filename: at("worker/test/org.test.ts"), options: [{ tasks: ["worker/src/org/", "worker/test/org.test.ts"] }] },
  ],
  invalid: [
    { code: `db.prepare("INSERT OR REPLACE INTO dev_ledger (payer) VALUES (?)")`, filename: at("worker/src/dev.ts"), options: [{ dev_ledger: "worker/src/providers/local.ts" }], errors: [{ messageId: "owned" }] },
    { code: "db.prepare(`update dev_ledger set balance = 0`)", filename: at("worker/test/x.test.ts"), options: [{ dev_ledger: "worker/src/providers/local.ts" }], errors: [{ messageId: "owned" }] },
    { code: `sql.exec("UPDATE tasks SET state = 'done'")`, filename: at("worker/src/ops/work.ts"), options: [{ tasks: ["worker/src/org/"] }], errors: [{ messageId: "owned", data: { table: "tasks", owner: "worker/src/org/" } }] },
    { code: `sql.exec("SELECT id FROM tasks")`, filename: at("worker/src/organizer.ts"), options: [{ tasks: ["worker/src/org/"] }], errors: [{ messageId: "owned" }] },
  ],
});

tester.run("route-owner", todospace.rules["route-owner"], {
  valid: [
    { code: `const app = new Hono(); app.get("/x", h);`, filename: at("worker/src/http.ts"), options: [["worker/src/http.ts"]] },
    { code: `router.get("/x"); map.get("k");`, filename: at("worker/src/other.ts"), options: [["worker/src/http.ts"]] },
  ],
  invalid: [
    { code: `const r = new Hono();`, filename: at("worker/src/other.ts"), options: [["worker/src/http.ts"]], errors: [{ messageId: "route" }] },
    { code: `app.post("/v1/sneaky", h);`, filename: at("worker/src/other.ts"), options: [["worker/src/http.ts"]], errors: [{ messageId: "route" }] },
  ],
});
