// AGENTS.md conventions that a linter can check. Runs on workspace TypeScript sources through
// typescript-eslint's projectService (no build step).
import tseslint from "typescript-eslint";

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

const uiBareFetch = [
  {
    selector: "CallExpression[callee.name='fetch']",
    message: "AGENTS.md (One operation list): the UI calls operations through @todospace/spec's createClient (pass it headers or fetch; never call fetch here).",
  },
];

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "worker/public/**", "worker/src/vendor/**", "build/**"] },
  {
    files: ["spec/src/**/*.ts", "worker/src/**/*.ts", "ui/src/**/*.{ts,tsx}", "cli/src/**/*.ts"],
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
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["worker/src/**/*.ts"],
    ignores: ["worker/src/providers/http.ts", "worker/src/env.ts"],
    rules: { "no-restricted-syntax": ["error", ...bareFetch, ...envComparison] },
  },
  {
    files: ["worker/src/providers/http.ts"],
    rules: { "no-restricted-syntax": ["error", ...envComparison] },
  },
  {
    files: ["ui/src/**/*.{ts,tsx}"],
    rules: { "no-restricted-syntax": ["error", ...uiBareFetch] },
  },
);
