// Prices worked out from the cost model (pricing/costs.ts): the least whole micro-dollars that leave
// the margin aimed at. Run by itself (`pnpm run prices`) it writes them; as a check it reports files that
// are out of date, and margins outside the band (PRINCIPLES §4.2).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COSTS, PLATFORM, POLICY, RATES, UNITS, type Cost } from "../../pricing/costs.ts";
import type { Repo } from "./repo.ts";

type Policy = { readonly [K in keyof typeof POLICY]: number };

const usesOf = (use: Readonly<Record<string, number | undefined>>): number => Object.entries(RATES).reduce((sum, [what, rate]) => sum + rate * (use[what] ?? 0), 0);

export interface Price {
  microdollars: number;
  cost: number;
  margin: number;
}

/** What is left of a price, as a part of what is kept of it (PRINCIPLES §4.2). */
const marginOf = (price: number, cost: number, p: Policy): number => 1 - (cost + price * p.ledger) / (price * p.kept);

export function priceOf(cost: number, p: Policy = POLICY): Price {
  // A cost that is no number would come out as a price of nothing.
  if (!Number.isFinite(cost) || cost <= 0) throw new Error("a cost is a number above 0");
  const microdollars = Math.ceil(cost / (p.kept * (1 - p.target) - p.ledger));
  return { microdollars, cost: round(cost, 2), margin: round(marginOf(microdollars, cost, p), 3) };
}
const round = (n: number, digits: number): number => Number(n.toFixed(digits));

const costOf = (c: Cost): number => [...c.uses, { row_read: c.rows?.read ?? 0, row_written: c.rows?.written ?? 0 }].reduce((sum, use) => sum + usesOf(use), 0);

/** The margins that are wrong: under the floor, or over the ceiling with no reason given. */
export function outsideBand(prices: Record<string, Price & { above?: string | undefined }>, p: Policy = POLICY): string[] {
  const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
  return Object.entries(prices).flatMap(([sku, { microdollars, margin, above }]) => {
    if (margin < p.floor) return [`${sku} at ${String(microdollars)} µ$ leaves ${percent(margin)}, under the floor of ${percent(p.floor)}`];
    if (margin > p.ceiling && above === undefined) return [`${sku} at ${String(microdollars)} µ$ leaves ${percent(margin)}, over ${percent(p.ceiling)}: say why in pricing/costs.ts (above)`];
    return [];
  });
}

const LIST = Object.entries<Cost>(COSTS).map(([sku, c]) => ({ sku, each: c.each, above: c.above, rows: c.rows, ...priceOf(costOf(c)) }));

const GENERATED = "Generated from pricing/costs.ts by `pnpm run prices`: change that, not this.";

/** The files the cost model makes, by path. */
export function files(): Record<string, string> {
  const rows = LIST.map(({ sku, microdollars, cost, margin, rows: covers, each }) => `  ${sku}: ${JSON.stringify({ microdollars, cost, margin, read: covers?.read ?? 0, written: covers?.written ?? 0, each }).replace(/"(\w+)":/g, " $1: ").replace(/,(?= \w+: )/g, ",").replace(/}$/, " }")},`);
  const table = LIST.map(({ sku, microdollars, cost, margin, each, above }) => `| \`${sku}\` | ${String(microdollars)} | ${String(cost)} | ${(margin * 100).toFixed(1)}% | ${each}${above === undefined ? "" : ` (${above})`} |`);
  return {
    "spec/src/price-list.ts": `// ${GENERATED}\n// In micro-dollars. read and written are the rows one unit covers.\nexport const PRICED_FOR = ${JSON.stringify(PLATFORM)};\n/** How much of each is one unit. */\nexport const PRICE_UNITS = ${JSON.stringify(UNITS).replace(/"(\w+)":/g, " $1: ").replace(/}$/, " }")} as const;\nexport const PRICES = {\n${rows.join("\n")}\n} as const;\n`,
    "pricing/prices.md": `# Prices\n\n${GENERATED}\nIn micro-dollars (µ$), a million to the US dollar, on ${PLATFORM}. [How they are worked out](../docs/business/pricing.md).\n\n| What | Price | Costs at most | Margin | For each |\n|---|---|---|---|---|\n${table.join("\n")}\n`,
  };
}

/** The check: what is out of date, or outside the band. */
export function prices(repo: Repo): string[] {
  const stale = Object.entries(files()).flatMap(([path, text]) => (repo.exists(path) && readFileSync(join(repo.root, path), "utf8") === text ? [] : [`${path} does not follow from pricing/costs.ts: run pnpm run prices`]));
  return [...stale, ...outsideBand(Object.fromEntries(LIST.map((p) => [p.sku, p])))];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) for (const [path, text] of Object.entries(files())) writeFileSync(join(import.meta.dirname, "../..", path), text);
