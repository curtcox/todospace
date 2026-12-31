// Problem reports (docs/problem-reports.md): where an instance's go.
// SubEtha carries them, sealed to a key only the operator can open. Without a topic of the operator's own there are none.
import { parseJson } from "./jsonc.ts";
import { s, validate, type Infer } from "./schema.ts";

/** One coordinate of a public P-256 key. */
const COORDINATE = s.str({ pattern: "^[A-Za-z0-9_-]{43}$" });

/** The line `subetha reports init` prints. It is public: pages are given it. A private key has a field more, and is refused. */
export const REPORT_SETTINGS = s.obj(
  {
    topic: s.str({ pattern: "^@[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?/[A-Za-z0-9_-]{1,64}$", description: "The operator's own topic at SubEtha" }),
    key: s.obj({ kty: s.enum(["EC"]), crv: s.enum(["P-256"]), x: COORDINATE, y: COORDINATE }, { description: "The public key reports are sealed to, as a JWK" }),
    days: s.int({ minimum: 1, maximum: 90, description: "How many days the topic keeps a report, which people are told" }),
  },
  { description: "Where problem reports go: the line `subetha reports init` prints. Without it none are taken or sent" },
);
export type ReportSettings = Infer<typeof REPORT_SETTINGS>;

/** Where reports about an instance go, which SubEtha carries them, and what is deployed there. */
export interface ReportsTo {
  to: ReportSettings;
  relay: string;
  release: string;
}

/** The setting from its text; null when there is none, or it is not one. */
export function reportSettings(text: string | undefined): ReportSettings | null {
  if (!text) return null;
  let given: unknown;
  try {
    given = parseJson(text);
  } catch {
    return null;
  }
  const { value, problems } = validate(REPORT_SETTINGS, given);
  return problems.length > 0 ? null : value;
}
