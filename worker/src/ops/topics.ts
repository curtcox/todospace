// Setting the SubEtha topics an organization uses (PLAN §5.10, §8.6): the token is tried first, with a message that
// says so, and only its sealed form goes to the organization's object, which keeps it.
import { DAY_MS, SERVICE_NAME } from "@todospace/spec";
import { alertsPage } from "../links.ts";
import { messagingOf } from "../providers/index.ts";
import type { Messaging, MessageTopic } from "../providers/types.ts";
import { seal } from "../sealed.ts";
import { orgHandler } from "./org.ts";
import type { HandlerOf, OpCtx } from "./types.ts";

/** Send a topic its first message, and see that the token does all else it is to. Answers the token sealed, or undefined when none is given: then the one there is stays. */
async function tried({ env, now }: OpCtx, { organization, topic, token }: { organization: string; topic: string; token?: string }, title: string, also?: (messaging: Messaging, to: MessageTopic, id: string) => Promise<void>): Promise<{ token?: string }> {
  if (token === undefined) return {};
  const messaging = messagingOf(env);
  const to = { topic, token };
  const id = await messaging.publish(to, { title, body: `Those of ${organization}`, priority: 2, tags: [SERVICE_NAME], click: alertsPage(env), expires: Math.floor((now + DAY_MS) / 1000) }, `hello-${crypto.randomUUID()}`);
  await also?.(messaging, to, id);
  return { token: await seal(env, organization, token) };
}

export const set_alert_topic: HandlerOf<"set_alert_topic"> = async (ctx, input) => {
  // Sending is not enough: it must be able to hear of an acknowledgement, and to make one, too.
  const sealed = await tried(ctx, input, `Alerts from ${SERVICE_NAME} will come here`, async (messaging, to, id) => {
    await messaging.asked(to, id);
    await messaging.acknowledge(to, id);
  });
  return orgHandler("set_alert_topic")(ctx, { ...input, ...sealed });
};

export const set_wake_topic: HandlerOf<"set_wake_topic"> = async (ctx, input) => orgHandler("set_wake_topic")(ctx, { ...input, ...(await tried(ctx, input, `Idle ${SERVICE_NAME} workers will be woken from here`)) });
