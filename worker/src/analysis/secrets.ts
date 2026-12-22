// Text that looks like a credential (PLAN §11). Everyone in an organization can read its tasks, and
// agents are given them, so one pasted there is no longer secret. Only shapes that are hardly ever
// anything else: a false alarm would stop honest work.
import { INVITATION_CODE, isRecord } from "@todospace/spec";

const KEY_BLOCK = "[A-Z ]*PRIVATE KEY(?: BLOCK)?-----";

/** What each kind is called, and its shape. */
const SHAPES: readonly (readonly [string, string])[] = [
  ["private key", `-----BEGIN ${KEY_BLOCK}[\\s\\S]*?(?:-----END ${KEY_BLOCK}|$)`],
  ["GitHub token", "\\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{40,255})\\b"],
  ["AWS access key", "\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b"],
  ["Slack token", "\\bxox[abeoprs]-[A-Za-z0-9-]{20,}"],
  ["Google API key", "\\bAIza[A-Za-z0-9_-]{35}"],
  ["npm token", "\\bnpm_[A-Za-z0-9]{36}\\b"],
  ["Stripe key", "\\b[rs]k_live_[A-Za-z0-9]{16,}"],
  ["model API key", "\\bsk-(?:(?:ant|proj|svcacct)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{40,})"],
  ["signed token", "\\beyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{20,}"],
  ["invitation code", `\\b${INVITATION_CODE.prefix}[0-9A-Z]{${String(INVITATION_CODE.length)}}\\b`],
];
const ANY = new RegExp(SHAPES.map(([, shape]) => `(${shape})`).join("|"), "g");

export interface FoundSecret {
  /** Where, as schema problems say it: tasks[0].body. */
  path: string;
  kind: string;
}

/** A value with every credential in its text replaced by a marker saying so, and what was found where. */
export function withoutSecrets(value: unknown, path = ""): { value: unknown; found: FoundSecret[] } {
  const found: FoundSecret[] = [];
  const clean = (v: unknown, at: string): unknown => {
    if (typeof v === "string") {
      return v.replace(ANY, (_match, ...groups: unknown[]) => {
        const kind = SHAPES[groups.findIndex((g) => g !== undefined)]?.[0] ?? "secret";
        found.push({ path: at, kind });
        return `[${kind} removed]`;
      });
    }
    if (Array.isArray(v)) return v.map((x, i) => clean(x, `${at}[${String(i)}]`));
    if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, at === "" ? k : `${at}.${k}`)]));
    return v;
  };
  return { value: clean(value, path), found };
}
