// The organization's Durable Object: its schema is applied once, in full, and enforces its sets.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { OrgDO } from "../../src/durable/organization.ts";
import type { Env } from "../../src/env.ts";
import { ORG_MIGRATIONS, ORG_TABLES, migrate } from "../../src/org/schema.ts";

const orgs = (env as unknown as Env).ORG;
const fresh = () => orgs.get(orgs.idFromName(`org_${crypto.randomUUID()}`));

describe("the organization schema", () => {
  it("creates every table, once", async () => {
    await runInDurableObject(fresh(), (_o: OrgDO, state) => {
      const tables = state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray().map((r) => r.name);
      expect(tables.sort()).toEqual([...ORG_TABLES, "schema_migrations"].sort());
      migrate(state.storage);
      expect(state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations").one().n).toBe(ORG_MIGRATIONS.length);
    });
  });

  it("refuses a state outside the closed set", async () => {
    await runInDurableObject(fresh(), (_o: OrgDO, state) => {
      const insert = (s: string) =>
        state.storage.sql.exec("INSERT INTO tasks (id, queue, title, state, reported_by, created_at, updated_at) VALUES (?, 'default', 't', ?, 'p', 0, 0)", `tsk_${s}`, s);
      insert("open");
      expect(() => insert("pending")).toThrow(/CHECK constraint failed/);
    });
  });
});
