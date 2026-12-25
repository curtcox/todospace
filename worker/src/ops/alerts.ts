// Setting where alerts are sent (PLAN §5.10): the token is tried first, with a message that says so, and only
// its sealed form goes to the organization's object, which keeps it.
import { DAY_MS, SERVICE_NAME } from "@todospace/spec";
import { alertsPage } from "../links.ts";
import { messagingOf } from "../providers/index.ts";
import { seal } from "../sealed.ts";
import { orgHandler } from "./org.ts";
import type { HandlerOf } from "./types.ts";

export const set_alert_topic: HandlerOf<"set_alert_topic"> = async (ctx, input) => {
  const set = orgHandler("set_alert_topic");
  const { env, now } = ctx;
  const { organization, topic, token } = input;
  if (token === undefined) return set(ctx, input);
  const messaging = messagingOf(env);
  const to = { topic, token };
  const hello = { title: `Alerts from ${SERVICE_NAME} will come here`, body: `Those of ${organization}`, priority: 2, tags: [SERVICE_NAME], click: alertsPage(env), expires: Math.floor((now + DAY_MS) / 1000) } as const;
  const id = await messaging.publish(to, hello, `hello-${crypto.randomUUID()}`);
  // Sending is not enough: it must be able to hear of an acknowledgement, and to make one, too.
  await messaging.asked(to, id);
  await messaging.acknowledge(to, id);
  return set(ctx, { ...input, token: await seal(env, organization, token) });
};
