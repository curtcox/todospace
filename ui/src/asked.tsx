// The page while another app waits for an answer (callback.ts): who asks, what will be sent there,
// and the choice or the report it asked for.
import { CALLBACK_VERBS, rolesGive, type CallbackVerb, type Role, type Scope } from "@todospace/spec";
import { answer, ignore, taskAnswer, type Asked } from "./callback.ts";
import { attempt } from "./forms.ts";
import { useMessage } from "./parts.tsx";
import { org } from "./session.ts";
import { Tasks } from "./tasks.tsx";
import { ReportNew } from "./work.tsx";

const VERBS: Record<CallbackVerb, { scope: Scope; asks: string }> = {
  pick: { scope: "tasks:read", asks: "asks you to choose a task" },
  report: { scope: "tasks:report", asks: "asks you to report work that needs doing" },
};
const verbOf = (to: Asked): CallbackVerb | undefined => CALLBACK_VERBS.find((v) => v === to.verb);

/** Who asks, and the ways out: shown whoever is signed in, or nobody. */
export function AskedBy({ to }: { to: Asked }) {
  const verb = verbOf(to);
  return (
    <section class="panel">
      <h2>Another app is waiting</h2>
      <p>
        <strong>{to.origin}</strong> {verb ? `${VERBS[verb].asks}. If you do, it is sent the task's id, title and address, and the organization's id.` : `asks for “${to.verb}”, which todospace does not do.`}
      </p>
      <div class="actions">
        <button type="button" onClick={() => { answer(to, verb ? { cancelled: true } : { error: { code: "unsupported_verb", message: `todospace answers ${CALLBACK_VERBS.join(" and ")}` } }); }}>
          {verb ? "Go back without" : "Go back"}
        </button>
        <button type="button" class="quiet" onClick={ignore}>
          Stay here
        </button>
      </div>
    </section>
  );
}

/** What was asked for, once an organization is chosen. */
export function AskedFor({ to, roles }: { to: Asked; roles: readonly Role[] }) {
  const { say, message } = useMessage();
  const verb = verbOf(to);
  if (!verb) return null;
  if (!rolesGive(roles, VERBS[verb].scope)) return <p class="said">Your roles in this organization do not allow that. Switch to another, or go back.</p>;
  const send = (task: { id: string; title: string }) => {
    answer(to, taskAnswer(org.value, task));
  };
  switch (verb) {
    case "pick":
      return <Tasks choose={send} />;
    case "report":
      return (
        <>
          {message}
          <ReportNew start={to} button="Report and go back" change={(what) => attempt(say, async () => { say(await what()); })} then={send} />
        </>
      );
  }
}
