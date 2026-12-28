// An owner's settings (PLAN §7): the organization's name, who can see it, whether it gives out work, the queues and
// capabilities it declares, and the policies that decide the order of work, limits and leases.
import { useSignal } from "@preact/signals";
import type { AlertTopicView, BlockedReporter, CapabilityView, ContentStoreView, PauseReply, PolicyView, QueueView, ReplyOf, Usage, WakeTopicView } from "@todospace/spec";
import { Money } from "./billing.tsx";
import { useChanges } from "./parts.tsx";
import { client, current, org } from "./session.ts";
import { AlertTopic, WakeTopic } from "./topics.tsx";
import { Name, Pause } from "./settings/about.tsx";
import { Capabilities } from "./settings/capabilities.tsx";
import { ContentStore } from "./settings/content.tsx";
import { Delete, Export } from "./settings/leaving.tsx";
import { Blocked, Visible } from "./settings/outsiders.tsx";
import { Policy } from "./settings/policy.tsx";
import { Queues } from "./settings/queues.tsx";

type Shown = { members: ReplyOf<"list_members">["members"]; blocked: BlockedReporter[]; capabilities: CapabilityView[]; queues: QueueView[]; policies: PolicyView[]; paused: PauseReply["paused"]; alertsTo: AlertTopicView | null; wakesFrom: WakeTopicView | null; store: ContentStoreView | null };

export function Settings() {
  const usage = useSignal<Usage | null>(null);
  const shown = useSignal<Shown | null>(null);
  const load = async () => {
    const call = { organization: org.value };
    // First, and on its own: it is free, and what follows is refused while nobody can pay, which is put right there.
    usage.value = await client.value.call("get_usage", call);
    const [{ blocked }, { queues }, { capabilities }, { policies }, { paused }, alertTopic, wakeTopic, { store }, { members }] = await Promise.all([client.value.call("list_blocked_reporters", call), client.value.call("list_queues", call), client.value.call("list_capabilities", call), client.value.call("list_policies", call), client.value.call("get_outstanding", call), client.value.call("get_alert_topic", call), client.value.call("get_wake_topic", call), client.value.call("get_content_store", call), client.value.call("list_members", call)]);
    shown.value = { members, blocked, queues, capabilities, policies, paused, alertsTo: alertTopic.sent_to, wakesFrom: wakeTopic.sent_to, store };
  };
  const { change, message } = useChanges(load);
  const s = shown.value;
  return (
    <>
      {message}
      <Name change={change} />
      <Visible key={current.value?.visibility} change={change} />
      {usage.value && <Money usage={usage.value} change={change} />}
      <Export />
      {s && (
        <>
          <Pause paused={s.paused} change={change} />
          <AlertTopic key={s.alertsTo?.topic} sentTo={s.alertsTo} change={change} />
          <WakeTopic key={s.wakesFrom?.topic} sentTo={s.wakesFrom} change={change} />
          <ContentStore key={s.store?.set_at} store={s.store} change={change} />
          <Queues queues={s.queues} change={change} />
          <Capabilities capabilities={s.capabilities} members={s.members} change={change} />
          {(current.value?.visibility === "public" || s.blocked.length > 0) && <Blocked blocked={s.blocked} change={change} />}
          {s.policies.map((p) => (
            <Policy key={`${p.kind} ${String(p.version)}`} policy={p} change={change} />
          ))}
        </>
      )}
      <Delete />
    </>
  );
}
