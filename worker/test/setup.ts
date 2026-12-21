import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { beforeEach } from "vitest";

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);

const TABLES = ["idempotency"];

beforeEach(async () => {
  await e.DB.batch(TABLES.map((t) => e.DB.prepare(`DELETE FROM ${t}`)));
});
