// The SubEtha topics an organization uses: where its alerts are sent (PLAN §5.10), whose subscribers are told however
// each chose, and where its idle workers are woken from (§8.6).
import { useSignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { SUBETHA_ORIGIN, type AlertTopicView, type WakeTopicView } from "@todospace/spec";
import { present, relative } from "./forms.ts";
import { typed, type Change } from "./parts.tsx";
import { client, org } from "./session.ts";

const SubEtha = () => <a href={`${SUBETHA_ORIGIN}/console/`}>SubEtha</a>;

export function AlertTopic({ sentTo, change }: { sentTo: AlertTopicView | null; change: Change }) {
  const idsOnly = useSignal(sentTo?.ids_only ?? false);
  return (
    <Topic
      heading="Where alerts are sent"
      sentTo={sentTo}
      change={change}
      set={async (to) => (await client.value.call("set_alert_topic", { organization: org.value, ids_only: idsOnly.value, ...to })).sent_to}
      now={(topic) => `Alerts go to ${topic} now.`}
      remove={() => client.value.call("remove_alert_topic", { organization: org.value })}
      removed="Alerts are sent nowhere now."
      extra={
        <label class="check">
          <input type="checkbox" checked={idsOnly.value} onChange={(e) => (idsOnly.value = e.currentTarget.checked)} /> Send ids only, no titles or names
        </label>
      }
    >
      A topic at <SubEtha /> tells whoever subscribes to it, by push, text or phone, and goes on to the next way if nobody answers: each subscriber chooses there. Answering there marks the alert as seen here, and the other way around. Its owner makes a token there with the
      scopes publish and subscribe on this topic alone, and pays SubEtha for the messages.
    </Topic>
  );
}

export function WakeTopic({ sentTo, change }: { sentTo: WakeTopicView | null; change: Change }) {
  return (
    <Topic
      heading="Where idle workers are woken from"
      sentTo={sentTo}
      change={change}
      set={async (to) => (await client.value.call("set_wake_topic", { organization: org.value, ...to })).sent_to}
      now={(topic) => `Idle workers are woken from ${topic} now.`}
      remove={() => client.value.call("remove_wake_topic", { organization: org.value })}
      removed="Idle workers are not woken now: they ask again themselves."
    >
      A worker with nothing to do can listen at a topic at <SubEtha /> in place of asking again and again, and is told once there is work for it. The messages say nothing of the work. The topic's owner makes a token there with the scope publish on this topic alone, for here, and
      one with the scope subscribe, for the workers.
    </Topic>
  );
}

interface TopicProps {
  heading: string;
  sentTo: WakeTopicView | null;
  change: Change;
  set: (to: { topic: string; token?: string }) => Promise<WakeTopicView | null>;
  /** What to say once it is set. */
  now: (topic: string) => string;
  remove: () => Promise<unknown>;
  removed: string;
  extra?: ComponentChildren;
  /** What it is for. */
  children: ComponentChildren;
}

function Topic({ heading, sentTo, change, set, now, remove, removed, extra, children }: TopicProps) {
  const topic = useSignal(sentTo?.topic ?? "");
  const token = useSignal("");
  const save = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const to = await set({ topic: topic.value.trim(), ...present({ token: token.value.trim() }) });
      const tried = token.value !== "";
      token.value = "";
      return `${now(to?.topic ?? "nowhere")}${tried ? " A message there says so." : ""}`;
    });
  };
  const stop = () =>
    change(async () => {
      await remove();
      topic.value = "";
      return removed;
    });
  return (
    <form class="panel" onSubmit={save}>
      <h2>{heading}</h2>
      <p class="quiet">{children}</p>
      {sentTo && (
        <p>
          Sent to {sentTo.topic}, set by {sentTo.set_by} {relative(sentTo.set_at, Date.now())}.
          {sentTo.problem && ` The last message failed ${relative(sentTo.problem.at, Date.now())}: ${sentTo.problem.message}.`}
        </p>
      )}
      <div class="fields">
        <label>
          Topic <input required {...typed(topic)} placeholder="@ana/todospace" />
        </label>
        <label>
          Token <input type="password" autocomplete="off" required={topic.value.trim() !== sentTo?.topic} {...typed(token)} placeholder={sentTo ? "kept, unless you give another" : ""} />
        </label>
        {extra}
        <button>Save</button>
        {sentTo && (
          <button type="button" class="quiet" onClick={() => void stop()}>
            Stop sending
          </button>
        )}
      </div>
    </form>
  );
}
