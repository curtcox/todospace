// When a task that keeps failing gets another about it (PLAN §5.8), as a pure function checked
// against spec/vectors/rules.json.
import { REVIEWED_TAGS, type FailureClass, type RulePolicy, type SystemRule } from "@todospace/spec";

/** An attempt that ended badly: why it failed, or null for one whose lease expired. */
export interface BadEnd {
  class: FailureClass | null;
  at: number;
}

/** What a rule added about the task last. */
export interface Added {
  at: number;
  unfinished: boolean;
}

const AFTER_FAILURES = ["decompose", "research", "experiment"] as const satisfies readonly SystemRule[];
type AfterFailures = (typeof AFTER_FAILURES)[number];
/** The rule that answers each kind of failure. For a missing capability there is nothing to find out: the task needs another worker. */
const ANSWERS: Record<FailureClass, AfterFailures | null> = {
  too_large: "decompose",
  blocked_by_missing_info: "research",
  bug: "experiment",
  environment: "experiment",
  other: "experiment",
  wrong_capability: null,
};

/** The rules that add a task now: enough of what each answers has happened since it last did, and what it added is finished. */
export function rulesDue(ends: readonly BadEnd[], last: Partial<Record<SystemRule, Added>>, policy: RulePolicy): SystemRule[] {
  const due = (rule: SystemRule, after: number, counts: (end: BadEnd) => boolean): boolean =>
    after > 0 && last[rule]?.unfinished !== true && ends.filter((e) => e.at > (last[rule]?.at ?? -Infinity) && counts(e)).length >= after;
  const answering = (rule: AfterFailures) => due(rule, policy[`${rule}_after`], (e) => e.class !== null && ANSWERS[e.class] === rule);
  return [...AFTER_FAILURES.filter(answering), ...(due("root_cause", policy.root_cause_after, () => true) ? (["root_cause"] as const satisfies readonly SystemRule[]) : [])];
}

/** The tags, as they may be written, of tasks to review. */
export const REVIEWED: readonly string[] = REVIEWED_TAGS.flatMap((t) => [t, `#${t}`]);
