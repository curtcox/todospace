// Survey prototype (docs/checks.md): table ownership as generated no-restricted-syntax rules.
// usage: copy to the repository root (flat-config globs are relative to the config file), then
// npx eslint --no-warn-ignored -c eslint.ownership.mjs worker/src worker/test
import tseslint from "typescript-eslint";
// table -> the only source file that may name it in SQL
const OWNERS = {
  idempotency: "worker/src/idempotency.ts",
  dev_recordings: "worker/src/providers/recorder.ts",
  dev_ledger: "worker/src/providers/local.ts",
  dev_reservations: "worker/src/providers/local.ts",
};
const ownerFiles = [...new Set(Object.values(OWNERS))];
const rule = (tables) => ["error", ...tables.flatMap((t) => [
  { selector: `Literal[value=/\\b(FROM|INTO|UPDATE|TABLE|JOIN)\\s+${t}\\b/i]`, message: `table ${t} is owned by ${OWNERS[t]}` },
  { selector: `TemplateElement[value.raw=/\\b(FROM|INTO|UPDATE|TABLE|JOIN)\\s+${t}\\b/i]`, message: `table ${t} is owned by ${OWNERS[t]}` },
])];
const all = Object.keys(OWNERS);
export default tseslint.config(
  { files: ["worker/src/**/*.ts", "worker/test/**/*.ts"], languageOptions: { parser: tseslint.parser }, rules: { "no-restricted-syntax": rule(all) } },
  ...ownerFiles.map((f) => ({ files: [f], rules: { "no-restricted-syntax": rule(all.filter((t) => OWNERS[t] !== f)) } })),
);
