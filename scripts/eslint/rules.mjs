// Local ESLint rules for todospace's ownership conventions (AGENTS.md; docs/checks.md). Plain
// JavaScript so eslint.config.mjs can load it without a build step; checked by tsc (checkJs) and
// tested in scripts/test/eslint-rules.test.ts.
import { relative, sep } from "node:path";

/** @param {{ cwd: string; filename: string }} context */
const repoPath = (context) => relative(context.cwd, context.filename).split(sep).join("/");

/** @param {string} table */
const namedInSql = (table) => new RegExp(`\\b(?:FROM|INTO|UPDATE|TABLE|JOIN)\\s+${table}\\b`, "i");

/** @param {string} file @param {string} owner a file, or a folder ending in / */
const owns = (file, owner) => (owner.endsWith("/") ? file.startsWith(owner) : file === owner);

/**
 * Each table's SQL lives in its owning module (or folder); everything else reaches the table
 * through it. Options: { table: owner or [owners] }, each owner a file or a folder ending in /.
 * Only text where SQL names a table counts, so a module or test named like a table is not flagged.
 * @type {import("eslint").Rule.RuleModule}
 */
const tableOwner = {
  meta: {
    type: "problem",
    docs: { description: "SQL naming a table appears only in that table's owning module" },
    schema: [{ type: "object", additionalProperties: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] } }],
    messages: { owned: "table {{table}} is owned by {{owner}}: reach it through that module" },
  },
  create(context) {
    /** @type {Record<string, string | string[]>} */
    const owners = context.options[0] ?? {};
    const file = repoPath(context);
    const tables = Object.entries(owners)
      .map(([table, owner]) => ({ table, list: typeof owner === "string" ? [owner] : owner }))
      .filter(({ list }) => !list.some((o) => owns(file, o)))
      .map(({ table, list }) => ({ table, owner: list.join(" or "), re: namedInSql(table) }));
    /** @param {import("eslint").Rule.Node} node @param {string} text */
    const check = (node, text) => {
      for (const t of tables) if (t.re.test(text)) context.report({ node, messageId: "owned", data: { table: t.table, owner: t.owner } });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.raw);
      },
    };
  },
};

/** Hono methods that register routes or middleware. */
const ROUTE_METHODS = /^(?:get|post|put|patch|delete|options|on|all|use|route|mount|basePath)$/;

/**
 * Routes are registered only where the operation list is turned into routes (AGENTS.md: one
 * operation list). Options: the files allowed. Flags creating a Hono app, and route calls on
 * anything named app, elsewhere.
 * @type {import("eslint").Rule.RuleModule}
 */
const routeOwner = {
  meta: {
    type: "problem",
    docs: { description: "Hono apps and routes are created only in the allowed files" },
    schema: [{ type: "array", items: { type: "string" } }],
    messages: { route: "routes are registered only in {{files}}: add an operation to spec/src/operations.ts instead" },
  },
  create(context) {
    /** @type {string[]} */
    const allowed = context.options[0] ?? [];
    if (allowed.includes(repoPath(context))) return {};
    const data = { files: allowed.join(" and ") };
    return {
      NewExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "Hono") context.report({ node, messageId: "route", data });
      },
      CallExpression(node) {
        const c = node.callee;
        if (c.type === "MemberExpression" && c.object.type === "Identifier" && c.object.name === "app" && c.property.type === "Identifier" && ROUTE_METHODS.test(c.property.name)) {
          context.report({ node, messageId: "route", data });
        }
      },
    };
  },
};

export default {
  meta: { name: "todospace" },
  rules: { "table-owner": tableOwner, "route-owner": routeOwner },
};
