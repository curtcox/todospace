// Where alerts are sent (PLAN §5.10): a topic at SubEtha, whose subscribers it tells however each chose.
import { useSignal } from "@preact/signals";
import { SUBETHA_ORIGIN, type AlertTopicView } from "@todospace/spec";
import { present, relative } from "./forms.ts";
import { typed, type Change } from "./parts.tsx";
import { client, org } from "./session.ts";

export function AlertTopic({ sentTo, change }: { sentTo: AlertTopicView | null; change: Change }) {
  const topic = useSignal(sentTo?.topic ?? "");
  const token = useSignal("");
  const idsOnly = useSignal(sentTo?.ids_only ?? false);
  const save = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const set = await client.value.call("set_alert_topic", { organization: org.value, topic: topic.value.trim(), ids_only: idsOnly.value, ...present({ token: token.value.trim() }) });
      const tried = token.value !== "";
      token.value = "";
      return `Alerts go to ${set.sent_to?.topic ?? "nowhere"} now.${tried ? " A message there says so." : ""}`;
    });
  };
  const remove = () =>
    change(async () => {
      await client.value.call("remove_alert_topic", { organization: org.value });
      topic.value = "";
      return "Alerts are sent nowhere now.";
    });
  return (
    <form class="panel" onSubmit={save}>
      <h2>Where alerts are sent</h2>
      <p class="quiet">
        A topic at <a href={`${SUBETHA_ORIGIN}/console/`}>SubEtha</a> tells whoever subscribes to it, by push, text or phone, and goes on to the next way if nobody answers: each subscriber chooses there. Answering there marks the alert as seen here, and the other way
        around. Its owner makes a token there with the scopes publish and subscribe on this topic alone, and pays SubEtha for the messages.
      </p>
      {sentTo && (
        <p>
          Sent to {sentTo.topic}, set by {sentTo.set_by} {relative(sentTo.set_at, Date.now())}.
          {sentTo.problem && ` The last message failed ${relative(sentTo.problem.at, Date.now())}: ${sentTo.problem.message}.`}
        </p>
      )}
      <div class="fields">
        <label>
          Topic <input required {...typed(topic)} placeholder="@ana/alerts" />
        </label>
        <label>
          Token <input type="password" autocomplete="off" required={topic.value.trim() !== sentTo?.topic} {...typed(token)} placeholder={sentTo ? "kept, unless you give another" : ""} />
        </label>
        <label class="check">
          <input type="checkbox" checked={idsOnly.value} onChange={(e) => (idsOnly.value = e.currentTarget.checked)} /> Send ids only, no titles or names
        </label>
        <button>Save</button>
        {sentTo && (
          <button type="button" class="quiet" onClick={() => void remove()}>
            Stop sending
          </button>
        )}
      </div>
    </form>
  );
}
