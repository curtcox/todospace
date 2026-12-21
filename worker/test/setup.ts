import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach } from "vitest";
import { MIGRATIONS, TABLES } from "./migrations.ts";

const db = (env as unknown as { DB: D1Database }).DB;
await applyD1Migrations(db, MIGRATIONS);
if (!TABLES.length) throw new Error("no tables found in the migrations");

// Each test starts with every table empty.
beforeEach(async () => {
  await db.batch(TABLES.map((t) => db.prepare(`DELETE FROM ${t}`)));
});
