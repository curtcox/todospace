// Sending an organization's alerts to its SubEtha topic, and hearing what became of them (PLAN §5.10).
// Run by the organization's object on its alarm, outside its transactions, since SubEtha is elsewhere:
// what to do and what came of it are kept (worker/src/org/telling.ts), so one cut short is done again,
// and a message sent twice is one at SubEtha, by its key.
import { ApiError } from "../errors.ts";
import { ackedOutside } from "../org/alerts.ts";
import type { OrgDb } from "../org/db.ts";
import { oweForMessage } from "../org/spending.ts";
import { alertTopic, askLater, dueSteps, messageFailed, messageOver, messageSent, topicWorks, type Step } from "../org/telling.ts";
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

export class Messenger {
  private readonly db: OrgDb;
  private readonly post: Post;

  constructor(db: OrgDb, post: Post) {
    this.db = db;
    this.post = post;
  }

  /** Do all that is due. What fails is tried again later, so this never does. */
  async run(now: number = Date.now()): Promise<void> {
    let steps: Step[] = [];
    this.post.transaction(() => (steps = dueSteps(this.db, now)));
    const topic = alertTopic(this.db);
    if (steps.length === 0 || topic === undefined) return;
    const ready = this.ready(topic.topic, topic.token_sealed);
    await Promise.all(
      steps.map(async (step) => {
        let keep: () => void;
        try {
          const { messaging, to } = await ready;
          keep = await this.take(step, messaging, to, now);
        } catch (e) {
          const why = e instanceof ApiError ? e.message : "todospace could not send it";
          if (!(e instanceof ApiError)) console.error("could not see to an alert's message", e);
          keep = () => {
            messageFailed(this.db, step.key, why, now);
          };
        }
        this.post.transaction(() => {
          // A topic set meanwhile has messages of its own, and this was about none of them.
          if (alertTopic(this.db)?.topic === topic.topic) keep();
          oweForMessage(this.db);
        });
      }),
    );
  }

  private async ready(topic: string, sealed: string): Promise<{ messaging: Messaging; to: MessageTopic }> {
    if (!(await this.post.isPaidFor())) throw new ApiError("payment_required", "nobody pays for this organization, so its alerts are not sent");
    return { messaging: this.post.messaging(), to: { topic, token: await this.post.unseal(sealed) } };
  }

  /** Do one thing at SubEtha. Answers how to keep what came of it. */
  private async take(step: Step, messaging: Messaging, to: MessageTopic, now: number): Promise<() => void> {
    const { db } = this;
    const over = () => {
      messageOver(db, step.key);
      topicWorks(db);
    };
    if (step.do === "send") {
      const id = await messaging.publish(to, { ...step.text, click: this.post.click, expires: Math.floor(step.expires / 1000) }, step.key);
      return () => {
        messageSent(db, step.key, id, now);
        topicWorks(db);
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
        topicWorks(db);
      };
    }
    return () => {
      over();
      if (ack !== "gone") ackedOutside(db, step.alert, ack.via, now);
    };
  }
}
