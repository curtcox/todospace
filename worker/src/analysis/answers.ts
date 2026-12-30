// Whether what is said of an open decision reads as its answer (PLAN §5.9), checked against
// spec/vectors/answers.json. The rules began as those of `tasklines audit`, which were tried on 77 open
// decisions in 38 task lists. Words can be wrong, so a manager is asked, and nothing is ever answered by this.

const CHOSE = "(?:chose|decided|approved|selected|picked)";
export const NAME = String.raw`(?!(?:After|All|Already|An?|Any|As|Before|Each|Every|Had|Has|Have|If|Is|It|Never|Nobody|None|Not|Nothing|Once|Options?|Some|That|The|They|This|To|Unless|Until|Was|What|Whatever|When|Which|While|Who|Whoever)\b)\p{Lu}[\p{L}'’-]+`;
export const PERSON = String.raw`(?:[Tt]he )?(?:[Oo]wner|[Dd]irector)`;

/** What a sentence with an answer has in it. */
const ANSWERS: readonly RegExp[] = [
  // “The owner, asked in a session, chose the second.”
  new RegExp(String.raw`\b${PERSON}\b[^.\n]{0,40}?\b(?:${CHOSE}|kept)\b`, "u"),
  // “Ana chose the second.” “I've decided on circles.”
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${NAME}|I|[Ww]e)(?:['’]ve)?(?: \([^)\n]{0,40}\))?(?: (?:has|have))?(?: (?:now|already|finally|just))? ${CHOSE}\b`, "u"),
  // “Approved by the owner.”
  new RegExp(String.raw`(?<!\b(?:be|being|get) )\b(?:[Cc]hosen|[Dd]ecided|[Aa]pproved|[Ss]elected|[Pp]icked) by (?:${PERSON}|${NAME})\b`, "u"),
  // “Owner 2027-03-01 (asked in session): the second.”
  new RegExp(String.raw`\b${PERSON} \d{4}-\d\d-\d\d[^:\n]{0,40}: *\S`, "u"),
  // “Decided to keep it.” “Answer: the second.”
  /^decided\b(?! (?:by|in|at|when|whether|once|later)\b)|^(?:decided|approved|chosen|answer|answered|decision)\b[^:\n]{0,40}: *\S/iu,
];
/** Before the answer: it is not one yet. */
const NOT_YET = /\b(?:not|never|nobody|nothing|until|unless|once|if|whether|before)\b|n['’]t\b/iu;
/** Put off, and not answered. */
const PUT_OFF = /\b(?:for now|not now|not yet|deferred|put off|until later)\b/iu;
/** What is still to be decided, so an answer up to there is not the whole of it. */
const LEFT = /(?:^|[\s*(])(?:left|remaining|still to (?:do|decide)|to decide|open questions?)\b[^\n]{0,30}?:|\bstill needs? to\b|\bstill to (?:do|decide)\b|\bopen questions?\b/imu;

export const sentences = (text: string): string[] =>
  text
    .split(/\n|(?<=[.;!?])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);

/** Whether someone chose something, if only to put it off. */
export function choosesIn(sentence: string): boolean {
  if (sentence.endsWith("?")) return false;
  return ANSWERS.some((shape) => {
    const found = shape.exec(sentence);
    return found !== null && !NOT_YET.test(sentence.slice(0, found.index + found[0].length));
  });
}

const answers = (sentence: string): boolean => !PUT_OFF.test(sentence) && choosesIn(sentence);

/** The last sentence that reads as the answer, of what was said, the oldest first; null if none does, or something said with it or since tells what is left to decide. */
export function answerIn(said: readonly string[]): string | null {
  let answer: string | null = null;
  for (const text of said) answer = LEFT.test(text) ? null : (sentences(text).filter(answers).at(-1) ?? answer);
  return answer;
}
