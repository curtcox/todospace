// Whether people who are no members may see the organization, and those of them who may not report to it.
import { useSignal } from "@preact/signals";
import { type BlockedReporter, LONGEST, type Visibility } from "@todospace/spec";
import { present } from "../forms.ts";
import { type Change, Table, typed } from "../parts.tsx";
import { client, current, loadOrganizations, org } from "../session.ts";

/** What each means, and what the button to change it says. */
const ABOUT: Record<Visibility, { now: string; change: string; to: Visibility }> = {
  private: { now: "Private: only its members can see it.", change: "Make it public", to: "public" },
  public: { now: "Public: anyone signed in can read its tasks, notes and attempts and report work to it, and pays for that themselves.", change: "Make it private", to: "private" },
};

export function Visible({ change }: { change: Change }) {
  const about = ABOUT[current.value?.visibility ?? "private"];
  const sure = useSignal(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const { visibility } = await client.value.call("set_visibility", { organization: org.value, visibility: about.to });
      sure.value = false;
      await loadOrganizations();
      return ABOUT[visibility].now;
    });
  };
  return (
    <form class="panel" onSubmit={submit}>
      <h2>Who can see it</h2>
      <p class="quiet">{about.now}</p>
      <div class="fields">
        {about.to === "public" && (
          <label class="check">
            <input type="checkbox" required checked={sure.value} onChange={(e) => (sure.value = e.currentTarget.checked)} /> Everything in its tasks, from before too, may be read by anyone, and what they have read can't be taken back
          </label>
        )}
        <button>{about.change}</button>
      </div>
    </form>
  );
}

/** How much outsiders may report is a policy, among the others. */
export function Blocked({ blocked, change }: { blocked: readonly BlockedReporter[]; change: Change }) {
  const reporter = useSignal("");
  const reason = useSignal("");
  const block = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const made = await client.value.call("block_reporter", { organization: org.value, reporter: reporter.value.trim(), ...present({ reason: reason.value.trim() }) });
      reporter.value = reason.value = "";
      return `${made.reporter} may report nothing more.`;
    });
  };
  const unblock = (who: string) =>
    change(async () => {
      await client.value.call("unblock_reporter", { organization: org.value, reporter: who });
      return `${who} may report work again.`;
    });
  return (
    <section class="panel">
      <h2>Blocked reporters</h2>
      {blocked.length === 0 ? (
        <p class="quiet">Nobody. Someone who is no member and is blocked can still read what is public, but reports nothing more.</p>
      ) : (
        <Table>
          {blocked.map((b) => (
            <tr key={b.reporter}>
              <td>{b.reporter}</td>
              <td>{b.reason}</td>
              <td>
                <button type="button" class="quiet" onClick={() => void unblock(b.reporter)}>
                  Unblock
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      <form class="fields" onSubmit={block}>
        <label>
          Who <input required {...typed(reporter)} placeholder="as in Reported by" />
        </label>
        <label>
          Why <input maxLength={LONGEST.remark} {...typed(reason)} />
        </label>
        <button>Block</button>
      </form>
    </section>
  );
}
