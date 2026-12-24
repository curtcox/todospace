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

/** What is put into a template, as the text the next rule reads has it. */
const PUT_IN = "\u0000";

/** The text before the first of these words, and the parts between its commas, not counting what is in parentheses. @param {string} text @param {RegExp} end */
function partsUntil(text, end) {
  const parts = [""];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? "";
    if (depth === 0 && (c === ")" || (/\W/.test(text[i - 1] ?? " ") && end.test(text.slice(i))))) break;
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += c;
  }
  return parts;
}

/** The columns of a table that some SQL writes; null stands for any that can't be read there. @param {string} text @param {string} table @returns {(string | null)[]} */
function columnsWritten(text, table) {
  /** @param {string} rest */
  const set = (rest) => partsUntil(rest, /^(?:WHERE|FROM|RETURNING)\b/i).map((p) => /^\s*(\w+)\s*=/.exec(p)?.[1]?.toLowerCase() ?? null);
  const updates = [...text.matchAll(new RegExp(`\\bUPDATE\\s+(?:OR\\s+\\w+\\s+)?${table}\\s+(?:AS\\s+\\w+\\s+)?SET\\b`, "gi"))].flatMap((m) => set(text.slice(m.index + m[0].length)));
  const inserts = [...text.matchAll(new RegExp(`\\bINTO\\s+${table}\\b`, "gi"))].flatMap((m) => {
    const rest = text.slice(m.index + m[0].length);
    const list = /^\s*\(([^)]*)\)/.exec(rest)?.[1];
    const clash = /\bDO\s+UPDATE\s+SET\b/i.exec(rest);
    return [...(list === undefined ? [null] : list.split(",").map((c) => /^\s*(\w+)\s*$/.exec(c)?.[1]?.toLowerCase() ?? null)), ...(clash ? set(rest.slice(clash.index + clash[0].length)) : [])];
  });
  return [...updates, ...inserts];
}

/**
 * Some columns are written by one module alone, so that what goes with a change is never left out.
 * Options: { table: { columns, owner } }, the owner a file. SQL elsewhere that writes one of them,
 * or whose list of columns can't be read where it stands, is flagged.
 * @type {import("eslint").Rule.RuleModule}
 */
const columnOwner = {
  meta: {
    type: "problem",
    docs: { description: "SQL that writes an owned column appears only in its owning module" },
    schema: [{ type: "object", additionalProperties: { type: "object", properties: { columns: { type: "array", items: { type: "string" } }, owner: { type: "string" } }, required: ["columns", "owner"], additionalProperties: false } }],
    messages: {
      owned: "{{table}}.{{column}} is written only by {{owner}}: change it through that module",
      unread: "which columns of {{table}} this writes can't be read here, and some are only {{owner}}'s to write: write them out, or go through that module",
    },
  },
  create(context) {
    /** @type {Record<string, { columns: string[]; owner: string }>} */
    const owned = context.options[0] ?? {};
    const file = repoPath(context);
    const tables = Object.entries(owned).filter(([, { owner }]) => owner !== file);
    /** @param {import("eslint").Rule.Node} node @param {string} text */
    const check = (node, text) => {
      for (const [table, { columns, owner }] of tables) {
        const written = new Set(columnsWritten(text, table));
        for (const column of columns) if (written.has(column)) context.report({ node, messageId: "owned", data: { table, column, owner } });
        if (written.has(null)) context.report({ node, messageId: "unread", data: { table, owner } });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateLiteral(node) {
        check(node, node.quasis.map((q) => q.value.raw).join(PUT_IN));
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
  rules: { "table-owner": tableOwner, "column-owner": columnOwner, "route-owner": routeOwner },
};
