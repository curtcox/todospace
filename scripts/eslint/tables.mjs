// Which module may name each table in SQL (docs/checks.md: ownership), worked out from the
// migrations, so that a new table cannot be left out. Plain JavaScript, as rules.mjs is.

/** The tables some SQL makes, or some source that holds SQL. @param {string} sql */
export const tablesIn = (sql) => [...sql.matchAll(/CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?(\w+)/g)].map((m) => m[1] ?? "");

/**
 * The owners of every table: one group's for its tables, and each of the others' as listed. A
 * table without an owner, or an owner without a table, is refused.
 * @param {{ group: { sql: string; owners: string[] }; others: { sql: string; owners: Record<string, string> } }} tables
 * @returns {Record<string, string | string[]>}
 */
export function tableOwners({ group, others }) {
  const listed = new Set(tablesIn(others.sql));
  const unowned = [...listed].filter((t) => !Object.hasOwn(others.owners, t));
  if (unowned.length > 0) throw new Error(`no module is named as the owner of ${unowned.join(", ")}: add it to TABLE_OWNERS in eslint.config.mjs`);
  const gone = Object.keys(others.owners).filter((t) => !listed.has(t));
  if (gone.length > 0) throw new Error(`no migration makes ${gone.join(", ")}: drop it from TABLE_OWNERS in eslint.config.mjs`);
  return { ...others.owners, ...Object.fromEntries(tablesIn(group.sql).map((t) => [t, group.owners])) };
}
