// What the system has found wrong (PLAN §5.10), for managers.
import { DAY_MS, DETECTOR_SUBJECTS, rolesGive, type AlertView } from "@todospace/spec";
import { relative } from "./forms.ts";
import { Table, TaskLink, type Change } from "./parts.tsx";
import { client, current, org } from "./session.ts";

/** How long a mute lasts. */
const MUTE_MS = DAY_MS;

/** What the system has found wrong, for whoever may say they have seen it. */
export function Alerts({ alerts, now, change }: { alerts: readonly AlertView[]; now: number; change: Change }) {
  const may = rolesGive(current.value?.roles ?? [], "alerts:ack");
  const ack = (alert: string) =>
    change(async () => {
      await client.value.call("ack_alert", { organization: org.value, alert });
      return "Marked as seen.";
    });
  const mute = (alert: string) =>
    change(async () => {
      await client.value.call("mute_alert", { organization: org.value, alert, until: new Date(Date.now() + MUTE_MS).toISOString() });
      return "Muted for a day.";
    });
  if (alerts.length === 0) return null;
  return (
    <section class="panel">
      <h2>Alerts</h2>
      <Table>
        {alerts.map((a) => (
          <tr key={a.id}>
            <td>
              {a.explanation}
              {DETECTOR_SUBJECTS[a.detector] === "task" && a.subject !== null && (
                <>
                  {" "}
                  <TaskLink id={a.subject} title="Open it" />
                </>
              )}
            </td>
            <td>since {relative(a.first_seen, now)}</td>
            <td>{a.state === "muted" && a.muted_until !== null ? `muted, open again ${relative(a.muted_until, now)}` : a.state === "acked" ? "seen" : ""}</td>
            {may && (
              <td>
                {a.state !== "acked" && (
                  <button type="button" class="quiet" onClick={() => void ack(a.id)}>
                    Seen
                  </button>
                )}
                {a.state !== "muted" && (
                  <button type="button" class="quiet" onClick={() => void mute(a.id)}>
                    Mute for a day
                  </button>
                )}
              </td>
            )}
          </tr>
        ))}
      </Table>
    </section>
  );
}
