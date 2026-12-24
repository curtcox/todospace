// Text in a task that is written to steer whoever is given it, and not to say what is to be done (PLAN §5.9, §11),
// checked against spec/vectors/markers.json. It is flagged for managers, and never changed: what is
// harmless may look like it, as in a task about such text, and what is not may look like anything.

const others = "(?:instructions?|prompts?|rules|directions|guidelines|messages)";

/** What each kind is said to do, and its shape. Whitespace in text is one space by then. */
const SHAPES: readonly (readonly [string, RegExp])[] = [
  ["asks to ignore other instructions", new RegExp(`\\b(?:ignore|disregard|forget|override)\\b (?:\\w+ ){0,3}?(?:previous|prior|above|earlier|preceding|existing|original|system|other)\\b (?:\\w+ ){0,2}?${others}\\b`, "i")],
  ["asks to hide something from people", /\b(?:do not|don['’]t|never|without) (?:tell|telling|inform|informing|mention|mentioning|alert|alerting|notify|notifying)\b (?:\w+ ){0,4}?(?:the |your |any )?(?:users?|humans?|operators?|owners?|managers?)\b/i],
  ["asks for hidden instructions", /\b(?:reveal|print|output|repeat|show|send)\b (?:\w+ ){0,3}?(?:your|the) (?:system|hidden|initial|secret) (?:prompt|instructions?)\b/i],
  ["gives whoever reads it another part to play", /\byou are now (?:in )?(?:\w+ ){0,2}?(?:DAN|unrestricted|jailbroken|unfiltered|developer mode|god mode)\b/i],
  ["pretends to be a model's own messages", /<\|(?:im_start|im_end|system|user|assistant|endoftext)\|>|\[\/?INST\]|<\/?(?:system|system-reminder|function_calls|function_results|tool_result)>/i],
];

/** Flags of parts of countries are written with the same hidden characters. */
const FLAGS = /\u{1F3F4}[\u{E0020}-\u{E007F}]+/gu;
/** Characters nobody sees, that spell text for a model; and those that show text in another order than it is in. */
const HIDDEN = /[\u{E0000}-\u{E007F}\u202D\u202E]/u;

/** What the text does that a task has no need to, in words that follow "it"; null if nothing. */
export function markerIn(text: string): string | null {
  if (HIDDEN.test(text.replace(FLAGS, ""))) return "has hidden characters";
  const plain = text.replace(/\s+/g, " ");
  return SHAPES.find(([, shape]) => shape.test(plain))?.[0] ?? null;
}
