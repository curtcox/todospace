// Whether what is said of a task reads as putting it off, or as waiting for something (PLAN §5.9), checked
// against spec/vectors/waits.json. The rules began as those of `tasklines audit`. Text about a feature that
// waits may look the same, so a manager is asked, and no task is ever held back by this.
import { NAME, PERSON, answerIn, choosesIn, sentences } from "./answers.ts";

/** “Owner 2027-03-01 (asked in session): …” says who and when, before what. */
const WHEN = new RegExp(String.raw`^(?:(?:${PERSON}|${NAME}) )?\d{4}-\d\d-\d\d[^:\n]{0,40}: *`, "u");

/** What a sentence that puts work off, or has it wait, has in it. A sentence in passing, as in “it waits for the server”, is more often about the product. */
const WAITS: readonly RegExp[] = [
  /^(?:not now|not yet|deferred|postponed|put off|on hold)(?:$|[.,:;!]| (?:until|till|by|to|for|because|since|while)\b)/iu,
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${PERSON}|${NAME}|I|[Ww]e)(?:['’]ve)?(?: (?:has|have))?(?: \w+ly)? (?:deferred|postponed|put (?:it |this )?off)\b`, "u"),
  new RegExp(String.raw`\b(?:deferred|postponed|put off) by (?:${PERSON}|${NAME})\b`, "u"),
  /^(?:(?:this |it |this task )?wait(?:s|ing)|wait) (?:for|on|until|till)\b/iu,
  /\bwaits? (?:for|on) `?(?:\^[A-Za-z]|tsk_)/iu,
  /^(?:(?:this|it|this task) is )?blocked (?:by|on)\b/iu,
  /^(?:do not|don['’]t) start(?: (?:this|it))? (?:until|before)\b/iu,
  /^not before\b/iu,
  /\bonly once (?:the|it|its|we|they|that|this|all|\^)/iu,
];
/** A step of the work, and not what comes before it: “Wait for the server, then …” */
const STEP = /^wait\b.*\bthen\b/iu;
const FOR_NOW = /\b(?:for now|not now|until later)\b/iu;
/** Said since, it waits no more. */
const OVER = /^(?:nothing (?:left )?to wait for|no longer waits?|go ahead|ready to (?:start|go))\b/iu;

/** In FTS5's syntax, words that every such text has some of (worker/src/org/texts.ts), so that few others are read. */
export const WAITING_WORDS =
  '"not now" OR "not yet" OR "for now" OR "until later" OR deferred OR postponed OR "put off" OR "put it off" OR "put this off" OR "on hold" OR (wait OR waits OR waiting) OR "blocked by" OR "blocked on" OR NEAR(start until, 2) OR NEAR(start before, 2) OR "not before" OR "only once"';

function waits(sentence: string, today: string): boolean {
  const what = sentence.replace(WHEN, "");
  if (what.endsWith("?")) return false;
  // One that names a day waits until then.
  const day = /\b(?:until|till|before) (\d{4}-\d\d-\d\d)\b/iu.exec(what)?.[1];
  if (day !== undefined && day <= today) return false;
  return (!STEP.test(what) && WAITS.some((shape) => shape.test(what))) || (FOR_NOW.test(sentence) && choosesIn(sentence));
}

/** The last sentence that does, of what was said, the oldest first; null if none does, or something said since has it go on. today is as 2027-03-01. */
export function waitIn(said: readonly string[], today: string): string | null {
  let wait: string | null = null;
  for (const text of said) {
    const all = sentences(text);
    const over = all.some((s) => OVER.test(s)) || answerIn([text]) !== null;
    wait = all.filter((s) => waits(s, today)).at(-1) ?? (over ? null : wait);
  }
  return wait;
}

/** The tasks a text names: by todospace's ids, and by names in a Tasklines file, as ^name. */
export const namedIn = (text: string): string[] => [...new Set([...text.matchAll(/\^[A-Za-z][\w-]*|\btsk_\w+/g)].map(([name]) => name))];
