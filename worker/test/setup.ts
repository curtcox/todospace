import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { beforeEach } from "vitest";

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);

/** Every table the migrations create, so each test starts empty. */
export const TABLES = e.TEST_MIGRATIONS.flatMap((m) => m.queries.flatMap((q) => [...q.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)].map((x) => x[1]!)));
if (!TABLES.length) throw new Error("no tables found in the migrations");

beforeEach(async () => {
  await e.DB.batch(TABLES.map((t) => e.DB.prepare(`DELETE FROM ${t}`)));
});
