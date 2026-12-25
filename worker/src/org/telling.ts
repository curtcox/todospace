// Telling people of alerts, by messages to a SubEtha topic (PLAN §5.10). Who is told, how, and how soon the next
// if nobody answers is for the topic's subscriptions there: here each open alert has a message, sent with how
// urgent it is, and asked about until someone has acknowledged it. Once an alert is seen, muted or
// over here, its message is acknowledged there, which stops the rest being told. This is what is kept;
// worker/src/durable/messenger.ts does the sending, outside any transaction.
import { ALERT_SEVERITIES, DAY_MS, DETECTOR_SUBJECTS, HOUR_MS, MINUTE_MS, MOST, cut, parseJson, s, validate, type AlertSeverity, type AlertState, type AlertView, type Infer } from "@todospace/spec";
import type { OrgCall, OrgDb } from "./db.ts";

/** How long an alert's message is tried, and then asked about. SubEtha keeps a key, and tells anyone of it, no longer. */
const TOLD_FOR = DAY_MS;
/** How long until one that failed is tried again, doubling each time; and one nobody has acknowledged asked about, as long again as it has waited. */
const AGAIN = { soonest: MINUTE_MS, latest: HOUR_MS } as const;
/** The longest title sent. SubEtha takes 256. */
const TITLE = 250;

/** How urgent a message is. Its topic's subscriptions choose from these: a text or a call for 5, say. */
const PRIORITY = { info: 2, warning: 3, critical: 5 } as const satisfies Record<AlertSeverity, number>;

export type TopicRow = { topic: string; token_sealed: string; ids_only: number; set_by: string; set_at: number; problem: string | null; problem_at: number | null };
const TOPIC_COLUMNS = "topic, token_sealed, ids_only, set_by, set_at, problem, problem_at";
export const alertTopic = (db: OrgDb): TopicRow | undefined => db.one<TopicRow>(`SELECT ${TOPIC_COLUMNS} FROM alert_topic WHERE one = 1`);

const TEXT = s.obj({ title: s.str(), body: s.str(), severity: s.enum(ALERT_SEVERITIES), tags: s.arr(s.str()) });
type Text = Infer<typeof TEXT>;
/** As it is sent. */
type Said = Omit<Text, "severity"> & { priority: (typeof PRIORITY)[AlertSeverity] };

/** What a message says of an alert: with ids only, nothing anyone in the organization wrote. */
function textOf(org: string, a: AlertView, idsOnly: boolean): Text {
  const about = DETECTOR_SUBJECTS[a.detector] === "task" && a.subject !== null ? `, about ${a.subject}` : "";
  return {
    title: idsOnly ? `${a.severity}: ${a.detector.replaceAll("_", " ")}` : cut(a.explanation, TITLE),
    body: `Alert ${a.id} in ${org}${about}`,
    severity: a.severity,
    tags: [a.severity, a.detector],
  };
}

/** An alert is open, or is worse than people were told: tell them. */
export function tell(db: OrgDb, { org, now }: OrgCall, a: AlertView): void {
  const topic = alertTopic(db);
  if (topic === undefined) return;
  // One sent before is acknowledged, so that nobody is called about both.
  answered(db, a.id, now);
  const waiting = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM alert_messages")?.n ?? 0;
  if (waiting >= MOST.alerts_sent && a.severity !== "critical") return;
  db.run("INSERT OR IGNORE INTO alert_messages (key, alert, message_json, made_at, act_at) VALUES (?, ?, ?, ?, ?)", `${a.id}-${String(now)}`, a.id, JSON.stringify(textOf(org, a, topic.ids_only === 1)), now, now);
}

/** An alert is seen, muted or over: see to its messages now. */
export const answered = (db: OrgDb, alert: string, now: number): void => {
  db.run("UPDATE alert_messages SET act_at = ? WHERE alert = ?", now, alert);
};

/** Forget every message: they were for another topic. */
export const forgetMessages = (db: OrgDb): void => {
  db.run("DELETE FROM alert_messages");
};
/** Try those that failed again now: there is another token. */
export const retryMessages = (db: OrgDb, now: number): void => {
  db.run("UPDATE alert_messages SET act_at = ? WHERE failures > 0", now);
};

/** When a message is next to be seen to. */
export const nextMessage = (db: OrgDb): number | null => db.one<{ at: number | null }>("SELECT MIN(act_at) AS at FROM alert_messages")?.at ?? null;

type MessageRow = { key: string; alert: string; message_json: string; made_at: number; sent_id: string | null; sent_at: number | null; failures: number; state: AlertState; newest: number };
/** What to do about a message: send it, ask about it, or acknowledge it there. */
export type Step = { key: string; alert: string } & ({ do: "send"; text: Said; expires: number } | { do: "ask" | "acknowledge"; id: string });

const DUE = `SELECT m.key, m.alert, m.message_json, m.made_at, m.sent_id, m.sent_at, m.failures, a.state,
  NOT EXISTS (SELECT 1 FROM alert_messages later WHERE later.alert = m.alert AND later.key > m.key) AS newest
  FROM alert_messages m JOIN alerts a ON a.id = m.alert`;

/** Whether people are still to hear of it. */
const isWanted = (m: MessageRow): boolean => m.state === "open" && m.newest === 1;

/** What there is to do now. Forgets the messages that nothing is left to do about. */
export function dueSteps(db: OrgDb, now: number): Step[] {
  return db.all<MessageRow>(`${DUE} WHERE m.act_at <= ? ORDER BY m.act_at LIMIT ?`, now, MOST.alerts_sent).flatMap((m): Step[] => {
    const { key, alert, sent_id: id } = m;
    const expires = m.made_at + TOLD_FOR;
    if (expires > now) {
      if (id !== null) return [{ key, alert, do: isWanted(m) ? "ask" : "acknowledge", id }];
      if (isWanted(m)) return [{ key, alert, do: "send", text: textIn(m.message_json), expires }];
    }
    messageOver(db, key);
    return [];
  });
}

/** A text kept by tell. */
function textIn(json: string): Said {
  const { value, problems } = validate(TEXT, parseJson(json));
  if (problems.length > 0) throw new Error("a message was not kept as written");
  const { severity, ...text } = value;
  return { ...text, priority: PRIORITY[severity] };
}

const between = (ms: number): number => Math.min(Math.max(ms, AGAIN.soonest), AGAIN.latest);

/** A message was sent: ask about it soon, or see to it at once if its alert was answered meanwhile. */
export function messageSent(db: OrgDb, key: string, id: string, now: number): void {
  db.run("UPDATE alert_messages SET sent_id = ?, sent_at = ?, failures = 0 WHERE key = ?", id, now, key);
  askLater(db, key, now);
}

/** Nobody has acknowledged it yet. */
export function askLater(db: OrgDb, key: string, now: number): void {
  const m = db.one<MessageRow>(`${DUE} WHERE m.key = ?`, key);
  if (m === undefined) return;
  db.run("UPDATE alert_messages SET failures = 0, act_at = ? WHERE key = ?", isWanted(m) ? now + between(now - (m.sent_at ?? now)) : now, key);
}

/** Nothing is left to do about a message. */
export const messageOver = (db: OrgDb, key: string): void => {
  db.run("DELETE FROM alert_messages WHERE key = ?", key);
};

/** It could not be done: why, for owners to see, and when to try again. */
export function messageFailed(db: OrgDb, key: string, why: string, now: number): void {
  const m = db.one<{ failures: number }>("UPDATE alert_messages SET failures = failures + 1 WHERE key = ? RETURNING failures", key);
  if (m === undefined) return;
  db.run("UPDATE alert_messages SET act_at = ? WHERE key = ?", now + between(AGAIN.soonest * 2 ** (m.failures - 1)), key);
  db.run("UPDATE alert_topic SET problem = ?, problem_at = ? WHERE one = 1", why, now);
}

/** SubEtha did what it was asked: whatever was wrong is not. */
export const topicWorks = (db: OrgDb): void => {
  db.run("UPDATE alert_topic SET problem = NULL, problem_at = NULL WHERE one = 1 AND problem IS NOT NULL");
};
