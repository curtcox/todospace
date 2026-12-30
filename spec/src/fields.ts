// Field schemas that operations' inputs and replies share, so an id or a queue name is described
// the same way wherever it appears.
import { s, defined, type Infer, type Schema } from "./schema.ts";
import { LONGEST, MOST } from "./limits.ts";
import { EVIDENCE_KINDS, FAILURE_CLASSES, ID_PREFIXES, type IdKind, type ValueCurveKind } from "./tasks.ts";

/** An id of the given kind: its prefix and a ULID. */
export const idOf = (kind: IdKind, description: string): Schema<string> => s.str({ pattern: `^${ID_PREFIXES[kind]}[0-9A-Za-z_-]{1,64}$`, description });

/** A queue's name. */
export const queueName = (description = "A queue"): Schema<string> => s.str({ pattern: "^[a-z0-9][a-z0-9_-]{0,63}$", description });

/** The queues a member may work in: what they ask for and report. Everyone may read every queue. */
export const memberQueues = (description: string): Schema<string[]> => s.arr(queueName(), { minItems: 1, maxItems: 50, description });

/** A capability's name: no comma, which separates names in a signature and in lists typed as text, and no space around it. */
export const CAPABILITY_NAME = s.str({ maxLength: LONGEST.capability, pattern: "^[^\\s,]([^,]*[^\\s,])?$", description: "A capability" });

/** The capabilities a member may offer: what an owner says they can do. */
export const memberCapabilities = (description: string): Schema<string[]> => s.arr(CAPABILITY_NAME, { maxItems: 100, description });

/** What a worker says of itself when it asks for work. */
export const ASK_STATUS = s.obj({
  "capabilities?": s.arr(CAPABILITY_NAME, { maxItems: 100, description: "What you can do now; a task is yours only if you offer everything it needs" }),
  "available_until?": s.time({ description: "When you stop taking work" }),
  "max_tasks?": s.int({ minimum: 1, description: "Your own WIP limit; the organization's wip policy caps it" }),
  "load?": s.num({ minimum: 0, maximum: 1, description: "A hint: how busy you are, 0 to 1" }),
  "max_effort_h?": s.num({ minimum: 0, description: "Only tasks estimated to take at most this many hours" }),
  "note?": s.str({ maxLength: 2000 }),
});

/** Characters that do something rather than show: a terminal obeys some, and no environment variable can hold a NUL. */
const CONTROL = "\\x00-\\x1f\\x7f-\\x9f";
/** A name or title for people to read, on one line: some text, not only spaces. */
export const shownText = (maxLength: number, description?: string): Schema<string> =>
  s.str({ minLength: 1, maxLength, pattern: `^[^${CONTROL}]*[^\\s${CONTROL}][^${CONTROL}]*$`, ...defined({ description }) });

/** How a task's value changes with time. */
export const VALUE_CURVE = s.tagged("kind", {}, {
  standard: {},
  deadline: { due: s.time({ description: "deadline: full value until then" }) },
  decay: { "start_by?": s.time({ description: "decay: value falls after then; default once reported" }) },
  expedite: {},
  window: { from: s.time({ description: "window: valuable from then" }), until: s.time({ description: "window: valuable until then, which is not before from" }) },
} satisfies Record<ValueCurveKind, unknown>, { description: "How the task's value changes with time (PLAN §2.3)" });
export type ValueCurve = Infer<typeof VALUE_CURVE>;

/** The units a task repeats by, as Tasklines writes them. */
export const REPEAT_UNITS = ["d", "w", "m", "y"] as const;
export type RepeatUnit = (typeof REPEAT_UNITS)[number];
/** How often a task repeats, as Tasklines' every: says it: d, 2w, 3m, y. */
export const EVERY = s.str({ pattern: `^([1-9]\\d{0,2})?[${REPEAT_UNITS.join("")}]$`, description: "How often it repeats: a number of days (d), weeks (w), months (m) or years (y), such as 2w. Once it is done the next one is reported, its deadline and start moved on past those missed; cancelling it ends that" });

/** What shows that something was done, or what came of it, by reference (PLAN §3.3). */
export const EVIDENCE = s.arr(s.obj({ kind: s.enum(EVIDENCE_KINDS), ref: s.str({ minLength: 1, maxLength: 2000, description: "A commit's SHA, a URL, or a 256t CID, alone or as a t256: link" }) }), { maxItems: 50 });
export type Evidence = Infer<typeof EVIDENCE>;

/** An answer to choose from, on one line. */
const CHOICE = shownText(LONGEST.choice);

/** What a task asks whoever does it, which must be answered for it to be done (PLAN §3.3). */
export const ASKS = s.obj(
  { "choices?": s.arr(CHOICE, { minItems: 2, maxItems: MOST.choices, description: "The answers to choose from, each different. Whoever answers may still give another, in words. Left out, any answer in words" }) },
  { description: "It is a question, such as a decision for someone to make: it can't be done without an answer, which goes to whoever does what waits for it" },
);

export type Asks = Infer<typeof ASKS>;

/** What came of a task, for those that wait for it (PLAN §3.3). */
export const RESULT = s.obj(
  {
    "choice?": { ...CHOICE, description: "Which of the task's choices, word for word. For another answer, only text" },
    "text?": s.str({ minLength: 1, maxLength: LONGEST.notes, pattern: "\\S", description: "What was found, made or decided; with a choice, why. What is too long for this goes at a link in evidence" }),
  },
  { description: "What came of it that others need: it goes with every task that waits for this one, to whoever does that" },
);
export type Result = Infer<typeof RESULT>;

/** Why an attempt at a task failed. */
export const FAILURE = s.obj({ class: s.enum(FAILURE_CLASSES), "detail?": s.str({ maxLength: LONGEST.notes }) }, { description: "Why" });

/** Something outside the organization: a source, and its id there. */
const outside = (source: string, id: string) => s.obj({ source: shownText(500, source), id: shownText(200, id) });
/** Where a task comes from outside todospace. An organization holds one task for each. */
export const EXTERNAL_REF = outside("Where the task is from, such as a repository and the file that lists it", "Its id there");
export type ExternalRef = Infer<typeof EXTERNAL_REF>;
/** What a task can wait for outside the organization. */
export const AWAITED = outside(
  "Where it happens, such as a repository or a service. For a task of another organization here, that organization's id: if you may read its tasks, the system looks there, and once the task is done nothing waits for it",
  "Its id there, such as a pull request's number, or the task's id",
);

/** A task's id. */
export const TASK_ID = idOf("task", "A task");

/** What a task waits for: another task, or something outside the organization, by the id explain_task gives it. */
export const PREREQUISITE_ID = s.str({ pattern: `^(${ID_PREFIXES.task}|${ID_PREFIXES.external})[0-9A-Za-z_-]{1,64}$`, description: "The task it waits for, or the id explain_task gives something outside that it waits for" });

/** A place in list_tasks: after a task and, where tasks go by when they are due, that time in ms. The task may since have changed, or be due at another time. */
export const TASK_PLACE = s.str({ pattern: `^(-?\\d{1,16}\\.)?${ID_PREFIXES.task}[0-9A-Za-z_-]{1,64}$` });

/** A calendar month (UTC). */
export const MONTH = s.str({ pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "A calendar month (UTC), as 2026-01" });

/** A principal's id: a worker, a reporter, a member. */
export const PRINCIPAL_ID = s.str({ minLength: 1, description: "A principal" });

/** A topic at SubEtha, by its whole name: @me/ would mean another to each who reads it. */
export const TOPIC_NAME = s.str({ pattern: "^@(?!me/)[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?/[A-Za-z0-9_-]{1,64}$", description: "A topic at SubEtha, by its whole name: @<handle>/<name>" });
/** An alert's id. */
export const ALERT_ID = idOf("alert", "An alert");

/** An invitation's id, which owners see and revoke it by; not its code. */
export const INVITATION_ID = idOf("invitation", "An invitation");

/** The input field naming the organization an operation acts in (the runner checks membership). */
export const ORGANIZATION_FIELD = "organization" satisfies IdKind;
/** The input field naming the lease a call is made on. */
export const LEASE_FIELD = "lease" satisfies IdKind;

/** The input field naming the queues to ask in, and the one holding a call until there is something to answer. */
export const QUEUES_FIELD = "queues";
export const WAIT_FIELD = "wait_s";

/** An organization's id. */
export const ORGANIZATION_ID = idOf("organization", "The organization");

/**
 * An invitation's code: a secret, shown once to the owner who made it and passed on to the one
 * invited. Its prefix says what it is; the rest is random, not a ULID, so it carries no time.
 */
export const INVITATION_CODE = { prefix: "inv_", length: 32 } as const;
export const INVITATION_CODE_SCHEMA = s.str({ pattern: `^${INVITATION_CODE.prefix}[0-9A-Z]{${String(INVITATION_CODE.length)}}$`, description: "An invitation's code" });
