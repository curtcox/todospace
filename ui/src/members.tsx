// The organization's members, and invitations for new ones (PLAN §8.1, owner settings). Owners
// only: the server refuses everyone else (admin:members).
import { useSignal } from "@preact/signals";
import { INVITATION_LIMITS, ROLES, type ReplyOf, type Role } from "@todospace/spec";
import { useEffect } from "preact/hooks";
import { errorText, relative } from "./forms.ts";
import { client, newKey, org } from "./session.ts";

type Member = ReplyOf<"list_members">["members"][number];
type Invitation = ReplyOf<"invite_member">;

export function Members() {
  const members = useSignal<Member[]>([]);
  const said = useSignal("");
  const load = async () => {
    try {
      members.value = (await client.value.call("list_members", { organization: org.value })).members;
    } catch (e) {
      said.value = errorText(e);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const now = Date.now();
  return (
    <>
      <Invite onInvite={load} say={(t) => (said.value = t)} />
      {said.value && <p class="said" role="status">{said.value}</p>}
      <section class="panel">
        <h2>Members</h2>
        <table>
          <thead>
            <tr>
              <th>Member</th>
              <th>Kind</th>
              <th>Roles</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {members.value.map((m) => (
              <tr key={m.principal}>
                <td>
                  {m.display_name}
                  <br />
                  <small class="id">{m.principal}</small>
                </td>
                <td>{m.kind}</td>
                <td>{m.roles.join(", ")}</td>
                <td>{relative(m.joined_at, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

function Invite({ onInvite, say }: { onInvite: () => Promise<void>; say: (text: string) => void }) {
  const roles = useSignal<Role[]>(["worker"]);
  const hours = useSignal(String(INVITATION_LIMITS.default_h));
  const made = useSignal<Invitation | null>(null);
  const toggle = (r: Role, on: boolean) => (roles.value = on ? [...roles.value, r] : roles.value.filter((x) => x !== r));
  const invite = async (e: Event) => {
    e.preventDefault();
    try {
      made.value = await client.value.call("invite_member", { organization: org.value, roles: roles.value, expires_in_h: Number(hours.value) }, { idempotencyKey: newKey() });
      say("");
      await onInvite();
    } catch (err) {
      say(errorText(err));
    }
  };
  return (
    <form class="panel" onSubmit={invite}>
      <h2>Invite someone</h2>
      <div class="fields">
        {ROLES.map((r) => (
          <label class="check" key={r}>
            <input type="checkbox" checked={roles.value.includes(r)} onChange={(e) => toggle(r, e.currentTarget.checked)} /> {r}
          </label>
        ))}
        <label>
          Hours it works <input type="number" min={1} max={INVITATION_LIMITS.max_h} value={hours.value} onInput={(e) => (hours.value = e.currentTarget.value)} />
        </label>
        <button disabled={roles.value.length === 0}>Make a code</button>
      </div>
      {made.value && (
        <p class="said" role="status">
          Give this code to the one you invite; it works once, until {new Date(made.value.expires_at).toLocaleString()}, as {made.value.roles.join(", ")}:{" "}
          <code class="invitation">{made.value.code}</code>
        </p>
      )}
    </form>
  );
}
