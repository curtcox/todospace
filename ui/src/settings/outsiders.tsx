// Whether people who are no members may see the organization, and those of them who may not report to it.
import { useSignal } from "@preact/signals";
import { type BlockedReporter, dollars, LONGEST, PRICES, type Visibility } from "@todospace/spec";
import { present } from "../forms.ts";
import { type Change, Table, typed } from "../parts.tsx";
import { publicLink } from "../route.ts";
import { client, current, loadOrganizations, org } from "../session.ts";

/** What each means, and what the button to change it says. */
const ABOUT: Record<Visibility, { now: string; change: string; to: Visibility }> = {
  private: { now: "Private: only its members can see it.", change: "Make it public", to: "public" },
  public: { now: "Public: anyone can read a copy of its tasks, made again up to every 15 minutes, and anyone signed in can report work to the queues opened to them below, at their own cost, for an owner to accept.", change: "Make it private", to: "private" },
};

export function Visible({ change }: { change: Change }) {
  const about = ABOUT[current.value?.visibility ?? "private"];
  const name = useSignal("");
  const called = current.value?.name ?? "";
  const submit = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      const { visibility } = await client.value.call("set_visibility", { organization: org.value, visibility: about.to, ...present({ name: name.value.trim() }) });
      await loadOrganizations();
      return ABOUT[visibility].now;
    });
  };
  return (
    <form class="panel" onSubmit={submit}>
      <h2>Who can see it</h2>
      <p class="quiet">{about.now}</p>
      {about.to === "private" && (
        <p>
          <a href={publicLink(org.value)}>What everyone sees</a>. It is listed nowhere: give the address to whomever you like.
        </p>
      )}
      <div class="fields">
        {about.to === "public" && (
          <label>
            Type its name, {called}, to make it public <input required autocomplete="off" maxLength={LONGEST.organization_name} {...typed(name)} />
          </label>
        )}
        <button disabled={about.to === "public" && name.value.trim() !== called}>{about.change}</button>
      </div>
      {about.to === "public" && <p class="quiet">Anyone may then read the titles and texts of its tasks, those from before too, and what they have read can't be taken back. It costs about {dollars(PRICES.public_org_month.microdollars)} a month, and as much as a read and a forecast each time the copy is made again.</p>}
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
        <p class="quiet">Nobody. Someone who is no member and is blocked can report nothing more.</p>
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
