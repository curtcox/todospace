// Survey prototype (docs/checks.md): typescript-eslint strict-type-checked plus assertion rules.
// usage: copy to the repository root, then npx eslint -c eslint.strict.mjs spec/src worker/src ui/src cli/src
import tseslint from "typescript-eslint";
export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "worker/public/**", "build/**"] },
  ...tseslint.configs.strictTypeChecked.map((c) => ({ ...c, files: ["spec/src/**/*.ts", "worker/src/**/*.ts", "ui/src/**/*.{ts,tsx}", "cli/src/**/*.ts"] })),
  {
    files: ["spec/src/**/*.ts", "worker/src/**/*.ts", "ui/src/**/*.{ts,tsx}", "cli/src/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }],
      "@typescript-eslint/no-unnecessary-condition": "error",
    },
  },
);
