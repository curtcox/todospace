// What the D1 migrations declare, read from the SQL the tests apply.
import { env, type D1Migration } from "cloudflare:test";

export const MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const statements = MIGRATIONS.flatMap((m) => m.queries);

/** Every table the migrations create. */
export const TABLES = statements.flatMap((q) => [...q.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)].map((x) => x[1]!));

/** Every `CHECK (column IN (...))` constraint, as "table.column" → its values. */
export function checkedSets(): Map<string, string[]> {
  const sets = new Map<string, string[]>();
  for (const q of statements) {
    const table = /CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i.exec(q)?.[1];
    for (const m of q.matchAll(/CHECK\s*\(\s*(\w+)\s+IN\s*\(([^)]*)\)\s*\)/gi)) {
      sets.set(`${table ?? "?"}.${m[1]!}`, m[2]!.split(",").map((v) => v.trim().replace(/^'|'$/g, "")));
    }
  }
  return sets;
}
