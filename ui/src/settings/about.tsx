// What an organization is called, and whether it gives out work.
import { useSignal } from "@preact/signals";
import { type PauseReply, LONGEST } from "@todospace/spec";
import { present, relative } from "../forms.ts";
import { type Change, typed } from "../parts.tsx";
import { client, current, loadOrganizations, org } from "../session.ts";

export function Name({ change }: { change: Change }) {
  const name = useSignal(current.value?.name ?? "");
  const rename = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const renamed = await client.value.call("update_organization", { organization: org.value, name: name.value.trim() });
      await loadOrganizations();
      return `It is called ${renamed.name} now.`;
    });
  };
  return (
    <form class="panel" onSubmit={rename}>
      <h2>Name</h2>
      <div class="fields">
        <label>
          What members see it called <input required maxLength={LONGEST.organization_name} {...typed(name)} />
        </label>
        <button>Rename</button>
      </div>
    </form>
  );
}

export function Pause({ paused, change }: { paused: PauseReply["paused"]; change: Change }) {
  const reason = useSignal("");
  const submit = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      if (paused) {
        await client.value.call("resume_organization", { organization: org.value });
        return "Work is given out again.";
      }
      await client.value.call("pause_organization", { organization: org.value, ...present({ reason: reason.value.trim() }) });
      reason.value = "";
      return "Paused.";
    });
  };
  return (
    <form class="panel" onSubmit={submit}>
      <h2>Giving out work</h2>
      <p class="quiet">
        {paused
          ? `Paused by ${paused.by} ${relative(paused.at, Date.now())}${paused.reason === null ? "" : `: ${paused.reason}`}.`
          : "While paused, no new work is given out. Workers keep what they hold, and work can still be reported."}
      </p>
      <div class="fields">
        {!paused && (
          <label>
            Why <input maxLength={LONGEST.remark} {...typed(reason)} />
          </label>
        )}
        <button>{paused ? "Resume" : "Pause"}</button>
      </div>
    </form>
  );
}
