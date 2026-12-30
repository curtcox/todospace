// The cases that measure a model on the import's second pass (docs/import-eval.md): moments in this
// repository's own history when TASKS.md had a task in progress, with what later commits show was
// true of it then. Each answer was read from those commits by hand.
import type { Answer } from "../../cli/src/review.ts";

/** Something that words in a task's title or body show it is about. */
export interface Topic {
  what: string;
  words: RegExp;
}

export interface Case {
  name: string;
  /** Why the answer is what it is. */
  because: string;
  /** The commit that is checked out, with the history before it and nothing after. */
  at: string;
  /** That commit's work is there, but TASKS.md is as it was before: the file lags behind the code. */
  lags?: true;
  /** A branch with this commit's work, an hour old, beside what is checked out. */
  branch?: { name: string; at: string };
  ref: string;
  /** What --needs says of the file's other tasks in doubt, so that only this one is asked about. */
  needs?: string;
  verdict: Answer["verdict"];
  /** The commits that did what is done: an answer must name one, or a file that one changed. HEAD is what is checked out. */
  shownBy: readonly string[];
  /** What was left to do, each of which the tasks must cover. */
  left: readonly Topic[];
  /** What was done already, which no task's title may ask for again. */
  done: readonly Topic[];
}

/** The one other task in doubt while it was open: it says who does it, and not what it needs. */
const SDK_PY = "^sdk-py=python";

export const CASES: readonly Case[] = [
  {
    name: "just-started",
    because: "The commit only marks it in progress; validate still looks fields up through the prototype.",
    at: "672a087e2e76efd26af658f0126ef153abbaf9df32606b199590fc883f6e768b",
    ref: "^own-keys",
    needs: SDK_PY,
    verdict: "as_written",
    shownBy: [],
    left: [],
    done: [],
  },
  {
    name: "just-planned",
    because: "The commit only adds tasks to TASKS.md, this one marked in progress; worker() still drops a report.",
    at: "e004dade48670c9402cda71b89284cd3c642b7338d20e03f2074e8d396c0f57a",
    ref: "^report-delivery",
    needs: SDK_PY,
    verdict: "as_written",
    shownBy: [],
    left: [],
    done: [],
  },
  {
    name: "nearly-done",
    because: "Replies are schemas, checked and published with links; the next commit turned on the stateful phase and closed it.",
    at: "be73fa94a220fe14234cc459938fe22497de930f0f990e95a0776b07f1f7cf30",
    ref: "^reply-schemas",
    needs: SDK_PY,
    verdict: "remains",
    shownBy: ["HEAD"],
    left: [{ what: "the stateful phase", words: /stateful/i }],
    done: [
      { what: "declaring the schemas", words: /\bdeclare\b.*\brepl(y|ies)\b/i },
      { what: "inferring the types", words: /\binfer/i },
    ],
  },
  {
    name: "half-done",
    because: "Visibility, paid reports, limits and blocks are there; the next commit made the public copy, and its rent, and closed it.",
    at: "578c3df85017d881fc5f68a975e681f5e028060d50b1565daa75076727904037",
    ref: "^public-orgs",
    verdict: "remains",
    shownBy: ["HEAD", "2489bbe3b5c206b996f6eec10faabcdb2a5488ca814eeae42bb97fef4f086865", "9169a323297fd50d298d4d704c1c7b97d94c701f8d0e5e0ad571aebd113439ac"],
    left: [
      { what: "the copy that anyone reads", words: /\b(cache[ds]?|snapshots?|anonymous(ly)?)\b/i },
      { what: "its rent", words: /\brent\b|public_org_month/i },
    ],
    done: [
      { what: "blocking reporters", words: /\bblock/i },
      { what: "reports that the reporter pays for", words: /\boutsiders?'? reports?\b/i },
    ],
  },
  {
    name: "file-lags",
    because: "The commit did all of it; only TASKS.md had still to say so.",
    at: "04ffaf8c78207cea4867cb16f5eed802ab38564818d9a64566c7acc689c790fc",
    lags: true,
    ref: "^manager-reads",
    needs: SDK_PY,
    verdict: "finished",
    shownBy: ["HEAD"],
    left: [],
    done: [],
  },
  {
    name: "someone-on-it",
    because: "Only the outsiders' funds are in what is checked out, and a branch of its name goes on with it, an hour old.",
    at: "6f0ab004febf99cab1929db68f663968dddcdcbe7918287d51fe141996f93c23",
    branch: { name: "public-orgs", at: "2489bbe3b5c206b996f6eec10faabcdb2a5488ca814eeae42bb97fef4f086865" },
    ref: "^public-orgs",
    verdict: "hold",
    shownBy: [],
    left: [],
    done: [],
  },
];
