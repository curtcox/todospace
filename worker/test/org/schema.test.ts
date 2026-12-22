// The organization's Durable Object: its schema is applied once, in full, and enforces its sets.
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ORG_MIGRATIONS, ORG_TABLES, migrate } from "../../src/org/schema.ts";
import { newOrg, stubOf } from "./harness.ts";

describe("the organization schema", () => {
  it("creates every table, once", async () => {
    await runInDurableObject(stubOf(newOrg()), (_o, state) => {
      // Without the tables SQLite keeps for the full-text index.
      const tables = state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'task_search_%'").toArray().map((r) => r.name);
      expect(tables.sort()).toEqual([...ORG_TABLES, "schema_migrations"].sort());
      migrate(state.storage);
      expect(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations").one().n).toBe(ORG_MIGRATIONS.length);
    });
  });

  it("refuses a state outside the closed set", async () => {
    await runInDurableObject(stubOf(newOrg()), (_o, state) => {
      const insert = (s: string) =>
        state.storage.sql.exec("INSERT INTO tasks (id, queue, title, state, reported_by, created_at, updated_at) VALUES (?, 'default', 't', ?, 'p', 0, 0)", `tsk_${s}`, s);
      insert("open");
      expect(() => insert("pending")).toThrow(/CHECK constraint failed/);
    });
  });
});
