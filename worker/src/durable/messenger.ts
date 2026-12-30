// Sending an organization's alerts to its SubEtha topic, and hearing what became of them (PLAN §5.10), and
// waking its idle workers from another (§8.6).
// Run by the organization's object on its alarm, outside its transactions, since SubEtha is elsewhere:
// what to do and what came of it are kept (worker/src/org/telling.ts, waking.ts), so one cut short is done again,
// and a message sent twice is one at SubEtha, by its key.
import { WAKE } from "@todospace/spec";
import { ApiError } from "../errors.ts";
import { ackedOutside } from "../org/alerts.ts";
import type { OrgDb } from "../org/db.ts";
import { oweForMessage } from "../org/money/owing.ts";
import { askLater, dueSteps, messageFailed, messageOver, messageSent, type Step } from "../org/telling.ts";
import { topicOf, topicWorks, type TopicRow } from "../org/topics.ts";
import { dueToWake, notWoken, woken, type Sleeper } from "../org/waking.ts";
import type { Messaging, MessageTopic } from "../providers/types.ts";

/** What the messenger needs of the object it runs in. */
export interface Post {
  messaging: () => Messaging;
  /** Read back a token that was sealed. */
  unseal: (sealed: string) => Promise<string>;
  /** Whether anyone pays for the organization: nobody does for one that is deleted. */
  isPaidFor: () => Promise<boolean>;
  /** Where people see an alert. */
  click: string;
  transaction: (what: () => void) => void;
}

export const unpaid = () => new ApiError("payment_required", "nobody pays for this organization, so nothing is sent");

/** Why something failed, for owners to see. */
export function whyOf(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  console.error("could not see to a message or a snapshot", e);
  return "todospace could not send it";
}

export class Messenger {
  private readonly db: OrgDb;
  private readonly post: Post;

  constructor(db: OrgDb, post: Post) {
    this.db = db;
    this.post = post;
  }

  /** Do all that is due. What fails is tried again later, so this never does. */
  async run(now: number = Date.now()): Promise<void> {
    await Promise.all([this.alerts(now), this.wake(now)]);
  }

  /** Wake the workers there is work for, with one message. A second would do no harm, so it is not kept until sent. */
  private async wake(now: number): Promise<void> {
    let due: Sleeper[] = [];
    this.post.transaction(() => (due = dueToWake(this.db, now)));
    const topic = topicOf(this.db, "wake_topic");
    if (due.length === 0 || topic === undefined) return;
    let keep = () => {
      woken(this.db, due, now);
    };
    try {
      const { messaging, to } = await this.ready(topic);
      await messaging.publish(to, { title: "There is work", body: "Ask for it", priority: 1, tags: due.map((s) => s.tag), expires: Math.floor(now / 1000) + WAKE.recheck_s }, `wake-${crypto.randomUUID()}`);
    } catch (e) {
      const why = whyOf(e);
      keep = () => {
        notWoken(this.db, why, now);
      };
    }
    this.post.transaction(() => {
      if (topicOf(this.db, "wake_topic")?.topic === topic.topic) keep();
      oweForMessage(this.db);
    });
  }

  private async alerts(now: number): Promise<void> {
    let steps: Step[] = [];
    this.post.transaction(() => (steps = dueSteps(this.db, now)));
    const topic = topicOf(this.db, "alert_topic");
    if (steps.length === 0 || topic === undefined) return;
    const ready = this.ready(topic);
    await Promise.all(
      steps.map(async (step) => {
        let keep: () => void;
        try {
          const { messaging, to } = await ready;
          keep = await this.take(step, messaging, to, now);
        } catch (e) {
          const why = whyOf(e);
          keep = () => {
            messageFailed(this.db, step.key, why, now);
          };
        }
        this.post.transaction(() => {
          // A topic set meanwhile has messages of its own, and this was about none of them.
          if (topicOf(this.db, "alert_topic")?.topic === topic.topic) keep();
          oweForMessage(this.db);
        });
      }),
    );
  }

  private async ready({ topic, token_sealed }: TopicRow): Promise<{ messaging: Messaging; to: MessageTopic }> {
    if (!(await this.post.isPaidFor())) throw unpaid();
    return { messaging: this.post.messaging(), to: { topic, token: await this.post.unseal(token_sealed) } };
  }

  /** Do one thing at SubEtha. Answers how to keep what came of it. */
  private async take(step: Step, messaging: Messaging, to: MessageTopic, now: number): Promise<() => void> {
    const { db } = this;
    const over = () => {
      messageOver(db, step.key);
      topicWorks(db, "alert_topic");
    };
    if (step.do === "send") {
      const id = await messaging.publish(to, { ...step.text, click: this.post.click, expires: Math.floor(step.expires / 1000) }, step.key);
      return () => {
        messageSent(db, step.key, id, now);
        topicWorks(db, "alert_topic");
      };
    }
    if (step.do === "acknowledge") {
      await messaging.acknowledge(to, step.id);
      return over;
    }
    const ack = await messaging.asked(to, step.id);
    if (ack === null) {
      return () => {
        askLater(db, step.key, now);
        topicWorks(db, "alert_topic");
      };
    }
    return () => {
      over();
      if (ack !== "gone") ackedOutside(db, step.alert, ack.via, now);
    };
  }
}
