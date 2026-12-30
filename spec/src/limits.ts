// The most that a text or a list a caller gives may hold, where more than one place must know: the
// schemas that refuse more, whoever adds to such a text, and the pages that ask for it. A limit only
// one schema has stays in that schema.

/** Texts, in characters. */
export const LONGEST = {
  /** A task's title. */
  title: 200,
  /** What a task says beside its title. */
  body: 20_000,
  /** What is said of a task: a note on it, what an attempt came to, or why it failed. */
  notes: 20_000,
  /** Why something was done, for the record. */
  reason: 2000,
  /** Words for people to read about a queue or a pause. */
  remark: 500,
  organization_name: 100,
  capability: 64,
  /** One of the answers a task gives to choose from. */
  choice: 200,
  /** The words to search for. */
  search: 200,
} as const;

/** Lists and numbers. */
export const MOST = {
  /** The hours a task may be estimated to take, some 50 working years: more could not be added up. */
  estimate_h: 100_000,
  /** The capabilities one task needs. */
  needs: 20,
  /** The answers one task gives to choose from. */
  choices: 20,
  /** What a task waited for that goes with it to whoever is given it: so many tasks, and so many characters of what was said of them. A command is passed the task in one environment variable, which holds no more than 128 KiB. */
  inputs: 20,
  inputs_characters: 12_000,
  /** The bytes that publish_content puts at HashBin at once: of a text, and of a file. */
  content_bytes: 256 * 1024,
  file_bytes: 2 * 1024 * 1024,
  /** An organization's alerts that wait at SubEtha for an answer, but for critical ones. */
  alerts_sent: 20,
} as const;

/** The page anyone may read of a public organization: so many of its latest unfinished tasks, and of those done in so many days, each with so many of those it waits for. */
export const PUBLIC_PAGE_HOLDS = { unfinished: 200, finished: 50, days: 30, after: 20 } as const;

/** For how many days a deleted organization can be brought back, before it is erased. */
export const DELETED_KEPT_DAYS = 30;

/** Waking idle workers (ask_for_work's wake): one sleeps no longer than so many seconds before it asks again, and one message wakes no more than so many. SubEtha takes 16 tags. */
export const WAKE = { recheck_s: 3600, tags: 16 } as const;

/** An organization's digests (system_run): at most one in so many hours, kept for so many days, and one covers no more than so many. */
export const DIGESTS = { every_h: 12, kept_days: 90, longest_days: 7 } as const;

/** How long a text is, as schemas count: characters, not UTF-16 units. */
export const characters = (text: string): number => [...text].length;
/** A text, or as much of its start as a limit allows. */
export const cut = (text: string, longest: number): string => [...text].slice(0, longest).join("");
