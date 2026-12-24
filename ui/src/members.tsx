// The organization's members, and invitations for new ones (PLAN §7, owner settings). Owners
// only: the server refuses everyone else (members:read, admin:members), and keeps every organization an owner.
import { useSignal } from "@preact/signals";
import { INVITATION_LIMITS, ROLES, list, type Member, type ReplyOf, type Role } from "@todospace/spec";
import { ANY_CAPABILITY, EVERY_QUEUE, capabilitiesText, present, queuesText, relative } from "./forms.ts";
import { typed, useChanges, type Change } from "./parts.tsx";
import { client, me, org } from "./session.ts";

type Invitation = ReplyOf<"invite_member">;
type OpenInvitation = ReplyOf<"list_invitations">["invitations"][number];

/** Roles with one added or taken away, in ROLES' order. */
const toggled = (roles: readonly Role[], r: Role, on: boolean): Role[] => ROLES.filter((x) => (x === r ? on : roles.includes(x)));

export function Members() {
  const members = useSignal<Member[]>([]);
  const invitations = useSignal<OpenInvitation[]>([]);
  const { change, message } = useChanges(async () => {
    const [m, i] = await Promise.all([client.value.call("list_members", { organization: org.value }), client.value.call("list_invitations", { organization: org.value })]);
    members.value = m.members;
    invitations.value = i.invitations;
  });
  const now = Date.now();
  return (
    <>
      <Invite change={change} />
      {message}
      <section class="panel">
        <h2>Open invitations</h2>
        {invitations.value.length === 0 ? (
          <p class="quiet">None: every code made has been used, has expired or was revoked.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Invitation</th>
                <th>Roles</th>
                <th>Queues</th>
                <th>Can do</th>
                <th>Made</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {invitations.value.map((i) => (
                <tr key={i.id}>
                  <td class="id">{i.id}</td>
                  <td>{i.roles.join(", ")}</td>
                  <td>{queuesText(i.queues)}</td>
                  <td>{capabilitiesText(i.capabilities)}</td>
                  <td>{relative(i.created_at, now)}</td>
                  <td>{new Date(i.expires_at).toLocaleString()}</td>
                  <td>
                    <button
                      type="button"
                      class="quiet"
                      onClick={() =>
                        void change(async () => {
                          await client.value.call("revoke_invitation", { organization: org.value, invitation: i.id });
                          return `Revoked ${i.id}: its code no longer works.`;
                        })
                      }
                    >
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section class="panel">
        <h2>Members</h2>
        <table>
          <thead>
            <tr>
              <th>Member</th>
              <th>Kind</th>
              <th>Roles</th>
              <th>Queues</th>
              <th>Can do</th>
              <th>Joined</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {members.value.map((m) => (
              <MemberRow key={m.principal} member={m} you={m.principal === me.value?.member} now={now} change={change} />
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

function MemberRow({ member: m, you, now, change }: { member: Member; you: boolean; now: number; change: Change }) {
  const confirming = useSignal(false);
  const setRoles = (roles: Role[]) =>
    change(async () => {
      await client.value.call("set_member_roles", { organization: org.value, principal: m.principal, roles });
      return `${m.display_name} is now ${roles.join(", ")}.`;
    });
  const queues = useSignal(m.queues?.join(", ") ?? "");
  const setQueues = (e: Event) => {
    e.preventDefault();
    void change(async () => {
      const now = await client.value.call("set_member_queues", { organization: org.value, principal: m.principal, ...present({ queues: list(queues.value) }) });
      return `${m.display_name} works in ${queuesText(now.queues)}.`;
    });
  };
  const capabilities = useSignal(m.capabilities?.join(", ") ?? "");
  const setCapabilities = (e: Event) => {
    e.preventDefault();
    void change(async () => {
      const now = await client.value.call("set_member_capabilities", { organization: org.value, principal: m.principal, ...present({ capabilities: list(capabilities.value) }) });
      return `${m.display_name} may offer ${capabilitiesText(now.capabilities)}.`;
    });
  };
  const remove = () =>
    change(async () => {
      await client.value.call("remove_member", { organization: org.value, principal: m.principal });
      return `Removed ${m.display_name}.`;
    });
  return (
    <tr>
      <td>
        {m.display_name}
        {you && " (you)"}
        <br />
        <small class="id">{m.principal}</small>
      </td>
      <td>{m.kind}</td>
      <td>
        {ROLES.map((r) => (
          <label class="check" key={r}>
            <input
              type="checkbox"
              checked={m.roles.includes(r)}
              disabled={m.roles.length === 1 && m.roles.includes(r)}
              onChange={(e) => void setRoles(toggled(m.roles, r, e.currentTarget.checked))}
            />{" "}
            {r}
          </label>
        ))}
      </td>
      <td>
        <form class="inline" onSubmit={setQueues}>
          <input aria-label={`Queues for ${m.display_name}`} {...typed(queues)} placeholder={EVERY_QUEUE} /> <button class="quiet">Set</button>
        </form>
      </td>
      <td>
        <form class="inline" onSubmit={setCapabilities}>
          <input aria-label={`Capabilities of ${m.display_name}`} {...typed(capabilities)} placeholder={m.capabilities?.length === 0 ? capabilitiesText([]) : ANY_CAPABILITY} /> <button class="quiet">Set</button>
        </form>
      </td>
      <td>{relative(m.joined_at, now)}</td>
      <td>
        {confirming.value ? (
          <>
            <button type="button" onClick={() => void remove()}>
              Remove {m.display_name}
            </button>{" "}
            <button type="button" class="quiet" onClick={() => (confirming.value = false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" class="quiet" onClick={() => (confirming.value = true)}>
            Remove
          </button>
        )}
      </td>
    </tr>
  );
}

function Invite({ change }: { change: Change }) {
  const roles = useSignal<Role[]>(["worker"]);
  const queues = useSignal("");
  const capabilities = useSignal("");
  const hours = useSignal(String(INVITATION_LIMITS.default_h));
  const made = useSignal<Invitation | null>(null);
  const invite = async (e: Event) => {
    e.preventDefault();
    await change(async () => {
      made.value = await client.value.call("invite_member", { organization: org.value, roles: roles.value, expires_in_h: Number(hours.value), ...present({ queues: list(queues.value), capabilities: list(capabilities.value) }) });
      return "";
    });
  };
  return (
    <form class="panel" onSubmit={invite}>
      <h2>Invite someone</h2>
      <div class="fields">
        {ROLES.map((r) => (
          <label class="check" key={r}>
            <input type="checkbox" checked={roles.value.includes(r)} onChange={(e) => (roles.value = toggled(roles.value, r, e.currentTarget.checked))} /> {r}
          </label>
        ))}
        <label>
          Only in queues <input {...typed(queues)} placeholder={EVERY_QUEUE} />
        </label>
        <label>
          Can do only <input {...typed(capabilities)} placeholder={ANY_CAPABILITY} />
        </label>
        <label>
          Hours it works <input type="number" min={1} max={INVITATION_LIMITS.max_h} {...typed(hours)} />
        </label>
        <button disabled={roles.value.length === 0}>Make a code</button>
      </div>
      {made.value && (
        <p class="said" role="status">
          Give this code to the one you invite; it works once, until {new Date(made.value.expires_at).toLocaleString()}, as {made.value.roles.join(", ")} in {queuesText(made.value.queues)}, able to do {capabilitiesText(made.value.capabilities)}:{" "}
          <code class="invitation">{made.value.code}</code>
        </p>
      )}
    </form>
  );
}
