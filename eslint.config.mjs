// AGENTS.md conventions that a linter can check. Runs on workspace TypeScript sources through
// typescript-eslint's projectService (no build step).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import tseslint from "typescript-eslint";
import todospace from "./scripts/eslint/rules.mjs";
import { tableOwners } from "./scripts/eslint/tables.mjs";

/** @param {string} path */
const read = (path) => readFileSync(join(import.meta.dirname, path), "utf8");

/** The organization's own tables (worker/src/org/schema.ts): only the code its Durable Object runs, and the schema's test. */
const ORG_TABLE_OWNERS = ["worker/src/org/", "worker/test/org/"];

/** Each table in D1 and the module whose SQL may name it. One that worker/migrations makes and is not here stops the lint. */
const TABLE_OWNERS = {
  idempotency: "worker/src/idempotency.ts",
  organizations: "worker/src/directory/",
  memberships: "worker/src/directory/",
  invitations: "worker/src/directory/",
  directory_events: "worker/src/directory/",
  public_pages: "worker/src/directory/",
  sessions: "worker/src/auth/sessions.ts",
  credentials: "worker/src/auth/credentials.ts",
  revocations: "worker/src/auth/credentials.ts",
  dev_issuer: "worker/src/providers/dba-local.ts",
  dev_credentials: "worker/src/providers/dba-local.ts",
  dev_approvals: "worker/src/providers/dba-local.ts",
  dev_recordings: "worker/src/providers/recorder.ts",
  dev_ledger: "worker/src/providers/local.ts",
  dev_reservations: "worker/src/providers/local.ts",
};
const D1_MIGRATIONS = "worker/migrations";
const OWNERS = tableOwners({
  group: { sql: read("worker/src/org/schema.ts"), owners: ORG_TABLE_OWNERS },
  others: { sql: readdirSync(join(import.meta.dirname, D1_MIGRATIONS)).map((f) => read(`${D1_MIGRATIONS}/${f}`)).join("\n"), owners: TABLE_OWNERS },
});
/** Columns that one module alone writes, since more must change with them. */
const COLUMN_OWNERS = { tasks: { columns: ["state", "version", "updated_at"], owner: "worker/src/org/state.ts" } };
/** Where the operation list becomes routes, sign-in's routes, and local mode's dev routes. */
const ROUTE_FILES = ["worker/src/http.ts", "worker/src/auth/routes.ts", "worker/src/dev.ts"];

const bareFetch = [
  {
    selector: "CallExpression[callee.name='fetch']",
    message: "AGENTS.md (Providers behind adapters): outbound HTTP goes through worker/src/providers/http.ts.",
  },
  {
    selector: "CallExpression[callee.object.name='globalThis'][callee.property.name='fetch']",
    message: "AGENTS.md (Providers behind adapters): outbound HTTP goes through worker/src/providers/http.ts.",
  },
];

const envComparison = [
  {
    selector: "BinaryExpression[left.property.name='ENVIRONMENT']",
    message: "AGENTS.md (Environment checks): use the helpers in worker/src/env.ts.",
  },
  {
    selector: "BinaryExpression[right.property.name='ENVIRONMENT']",
    message: "AGENTS.md (Environment checks): use the helpers in worker/src/env.ts.",
  },
];

const inheritedNames = [
  {
    selector: "BinaryExpression[operator='in'][left.type!='Literal']",
    message: "Every object answers to names like \"constructor\": ask Object.hasOwn whether it has a name that is not written here.",
  },
];

const uiBareFetch = [
  {
    selector: "CallExpression[callee.name='fetch']",
    message: "AGENTS.md (One operation list): the UI calls operations through @todospace/spec's createClient (pass it headers or fetch; never call fetch here).",
  },
];

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "worker/public/**", "build/**", "**/test-results/**", "**/playwright-report/**"] },
  // A disable comment must say why, and one that no longer suppresses anything fails.
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  { ...comments.recommended, files: ["spec/src/**/*.ts", "worker/src/**/*.ts", "ui/src/**/*.{ts,tsx}", "cli/src/**/*.ts", "scripts/src/**/*.ts", "actions/src/**/*.ts", "pricing/**/*.ts", "e2e/**/*.ts"] },
  {
    files: ["worker/src/**/*.ts", "worker/test/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    plugins: { todospace },
    rules: { "todospace/table-owner": ["error", OWNERS] },
  },
  {
    files: ["worker/src/**/*.ts"],
    rules: { "todospace/route-owner": ["error", ROUTE_FILES], "todospace/column-owner": ["error", COLUMN_OWNERS] },
  },
  {
    files: ["spec/src/**/*.ts", "worker/src/**/*.ts", "ui/src/**/*.{ts,tsx}", "cli/src/**/*.ts", "scripts/src/**/*.ts", "actions/src/**/*.ts", "pricing/**/*.ts", "e2e/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: false },
      ],
      "@typescript-eslint/no-floating-promises": "error",
      // docs/checks.md: assertions the type checker cannot verify, and checks it says are redundant.
      // The ones that remain are disabled where they stand, each with its reason.
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      // None remain (they were counted by the ratchet until 2026-12-21): handle the missing case.
      "@typescript-eslint/no-non-null-assertion": "error",
      "@eslint-community/eslint-comments/require-description": ["error", { ignore: [] }],
      "@eslint-community/eslint-comments/no-unused-disable": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["spec/src/**/*.ts", "worker/src/env.ts", "cli/src/**/*.ts", "scripts/src/**/*.ts", "actions/src/**/*.ts"],
    rules: { "no-restricted-syntax": ["error", ...inheritedNames] },
  },
  {
    files: ["worker/src/**/*.ts"],
    ignores: ["worker/src/providers/http.ts", "worker/src/env.ts"],
    rules: { "no-restricted-syntax": ["error", ...bareFetch, ...envComparison, ...inheritedNames] },
  },
  {
    files: ["worker/src/providers/http.ts"],
    rules: { "no-restricted-syntax": ["error", ...envComparison, ...inheritedNames] },
  },
  {
    files: ["ui/src/**/*.{ts,tsx}"],
    rules: { "no-restricted-syntax": ["error", ...uiBareFetch, ...inheritedNames] },
  },
);
