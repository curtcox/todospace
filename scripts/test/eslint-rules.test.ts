import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import todospace from "../eslint/rules.mjs";
import { tableOwners } from "../eslint/tables.mjs";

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

const STATE = { tasks: { columns: ["state", "version"], owner: "worker/src/org/state.ts" } };
const sql = (code: string, errors?: { messageId: string; data?: Record<string, string> }[]) => ({ code: `run(${code})`, filename: at("worker/src/org/leases.ts"), options: [STATE], ...(errors ? { errors } : {}) }) as { code: string; errors: { messageId: string }[] };
tester.run("column-owner", todospace.rules["column-owner"], {
  valid: [
    { code: "run(`UPDATE tasks SET state = ?, ${more} WHERE id = ?`)", filename: at("worker/src/org/state.ts"), options: [STATE] },
    sql(`"UPDATE tasks SET rescore_at = 0 WHERE state = 'open' AND version = 1"`),
    sql(`"UPDATE leases SET state = 1"`),
    sql(`"SELECT state FROM tasks WHERE id = ?"`),
    sql('`UPDATE tasks SET unmet = (SELECT COUNT(*) FROM edges e, x WHERE ${unmet("e")}), attempts = max(a, b) WHERE id = ?`'),
    sql(`"UPDATE tasks SET open_parts = open_parts + 1 WHERE id = ? RETURNING state"`),
  ],
  invalid: [
    sql(`"UPDATE tasks SET fence = ?, state = 'leased' WHERE id = ?"`, [{ messageId: "owned", data: { table: "tasks", column: "state", owner: "worker/src/org/state.ts" } }]),
    sql("`UPDATE tasks SET unmet = unmet + ${f(1, 2)} * 2, version = version + 1 WHERE id = ?`", [{ messageId: "owned" }]),
    sql("`update tasks set\n  Version = 1`", [{ messageId: "owned" }]),
    sql(`"INSERT INTO tasks (id, state) VALUES (?, ?)"`, [{ messageId: "owned" }]),
    sql(`"INSERT INTO tasks (id) VALUES (?) ON CONFLICT (id) DO UPDATE SET state = 'open'"`, [{ messageId: "owned" }]),
    sql("`UPDATE tasks SET ${columns} WHERE id = ?`", [{ messageId: "unread" }]),
    sql("`UPDATE tasks SET notes = 1, ${columns} WHERE id = ?`", [{ messageId: "unread" }]),
    sql(`"UPDATE tasks SET " + columns`, [{ messageId: "unread" }]),
    sql('`INSERT INTO tasks (${names.join(", ")}) VALUES (?)`', [{ messageId: "unread" }]),
    sql(`"INSERT INTO tasks SELECT * FROM old"`, [{ messageId: "unread" }]),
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

describe("the owners of tables", () => {
  const group = { sql: "CREATE TABLE tasks (id); CREATE VIRTUAL TABLE found USING fts5(x); CREATE TABLE IF NOT EXISTS versions (n)", owners: ["org/"] };
  it("are the group's for every table it makes, and as listed for the others", () => {
    expect(tableOwners({ group, others: { sql: "CREATE TABLE sessions (id)", owners: { sessions: "sessions.ts" } } })).toEqual({ tasks: ["org/"], found: ["org/"], versions: ["org/"], sessions: "sessions.ts" });
  });
  it("must be named for each table, and for no other", () => {
    expect(() => tableOwners({ group, others: { sql: "CREATE TABLE sessions (id)", owners: {} } })).toThrow("owner of sessions");
    expect(() => tableOwners({ group, others: { sql: "", owners: { sessions: "sessions.ts" } } })).toThrow("makes sessions");
  });
});
