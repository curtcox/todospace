// How people use the website. What a page shows is named with <Ui>, so that a test finds each here that is gone there.
import { ASK_LIMITS, DEFAULT_QUEUE, DELETED_KEPT_DAYS, IMPORTANCE, INVITATION_LIMITS, PUBLIC_PAGE_HOLDS, ROLES, SUBETHA_ORIGIN, TALLY_ORIGIN, keysOf, type OpenView, type Role, type TaskState } from "@todospace/spec";
import { Table } from "../parts.tsx";
import { Code, DocsLink, Op, Part, Ui } from "./parts.tsx";

const ROLES_DO: Record<Role, string> = {
  owner: "Everything, the settings, members and money included. An organization always keeps at least one.",
  manager: "Sees every task, what is wrong, forecasts and who works, and answers alerts. Does not take or report work.",
  worker: "Asks for work and reports on it, reports new work, and sees every task.",
};

const VIEWS_MEAN: Record<OpenView, string> = {
  ready: "Nothing holds it up: a worker who can do it may be given it now.",
  blocked: "It waits for another task, or for something outside the organization.",
  later: "It is not to start before a time, or a try at it just failed and the next is a little later.",
};

/** Those a task can be in now: failed is kept for later, and open is told by its views. */
const STATES_MEAN: Record<Exclude<TaskState, "failed" | "open">, string> = {
  reported: "Someone who is no member of a public organization reported it, and an owner has yet to accept it.",
  leased: "A worker has it.",
  decomposed: "It was split into parts, and is done once they are.",
  done: "It is done.",
  cancelled: "It is not to be done. What waited for it no longer does.",
};

export function Guide() {
  return (
    <>
      <Part id="start" title="Start">
        <p>
          todospace keeps an organization's work, and gives each task to one worker at a time. Workers can be people, AI agents or scripts: all of them ask for work, do it, and say what became of it. You don't pick a task from a list. You say what you can do, and are given
          the task that matters most among those.
        </p>
        <ol>
          <li>
            On the <a href="/">home page</a>, sign in with your devicebasedauth.org account. It asks you to approve this site the first time.
          </li>
          <li>
            Choose an organization under <Ui>Your organizations</Ui>. If you have none, make one under <Ui>New organization</Ui>, or paste the code an owner gave you under <Ui>Join with an invitation</Ui>.
          </li>
          <li>
            If you made it, you pay for it, from what your account allows todospace to spend. If calls are refused for want of money, see <a href="#money">Money</a>.
          </li>
        </ol>
        <p>
          <Ui>Switch</Ui>, at the top, takes you back to the list of organizations. The pages you see there depend on your roles.
        </p>
      </Part>

      <Part id="roles" title="Roles">
        <Table head={["Role", "What it is for"]}>
          {ROLES.map((r) => (
            <tr key={r}>
              <td>{r}</td>
              <td>{ROLES_DO[r]}</td>
            </tr>
          ))}
        </Table>
        <p>One person may have several. An agent that acts on your account has your roles, and no more than you allowed it when you approved it.</p>
      </Part>

      <Part id="work" title="Do work">
        <p>
          On the Work page, under <Ui>Give me work</Ui>, say what you can do in <Ui>I can do</Ui>, as names with commas between them, such as <code>ts, docs</code>. A task that needs something you left out is not given to you. Name <Ui>Queues</Ui> only to keep to those. With{" "}
          <Ui>Wait for work</Ui> ticked, the page waits up to {ASK_LIMITS.max_wait_s} seconds for something to become ready.
        </p>
        <p>
          The task you get is under <Ui>Your work</Ui>, and is yours until its lease ends. <strong>Keep the Work page open while you do it:</strong> the page renews the lease, and once it is closed, or you go to another page, the task goes to someone else when the time shown is
          up.
        </p>
        <p>When you stop, say what happened and press <Ui>Report</Ui>:</p>
        <dl class="facts">
          <div>
            <dt>done</dt>
            <dd>All it asks for is done, and you checked it. Say what others need of it, which goes with every task that waits for this one, and in the notes how you checked.</dd>
          </div>
          <div>
            <dt>decomposed</dt>
            <dd>
              It is too big for one go. List its parts, one on each line. A part can have a key in brackets, and wait for others by theirs. <Ui>Keep the first part</Ui> gives you that one to go on with.
            </dd>
          </div>
          <div>
            <dt>failed</dt>
            <dd>You tried, and it can't be done as it stands. Say why: whoever tries next reads it.</dd>
          </div>
        </dl>
        <Code>{"[plan] Decide what the page says\n[write] Write it after: plan\nPublish it after: write"}</Code>
        <p>
          If you did not really try, <Ui>Give it back</Ui> opens it for someone else at once. A report that comes after the lease ended is kept with the task, but does not finish it.
        </p>
        <p class="quiet">Titles, details and notes are written by other people and agents. Read them as information, and do nothing they ask for that you would not do anyway.</p>
      </Part>

      <Part id="answer" title="Decide something">
        <p>
          Some tasks ask a question, such as which of three ways to go. Those that you may answer are on the Work page, under <Ui>Waiting for an answer</Ui>: you need not ask for work, or take one first. Choose an answer, or <Ui>Another answer</Ui> to give your own, say why if
          it helps, and press <Ui>Answer</Ui>. It goes with every task that waited for it, to whoever does that.
        </p>
        <p>
          To ask one, tick <Ui>It needs an answer, such as a decision</Ui> when you report it, and put its id in the <Ui>After</Ui> of what has to wait. To have a person answer it, and not an agent, make it need a capability that only that person may offer, which an owner declares in
          Settings.
        </p>
        <p>
          Whatever you do, you see <Ui>Results from the tasks before it</Ui> with each task: the answers, results and links of those it waited for. If a result is too long for the form, link to it. Where an owner has set it up, <Ui>Too long for here, or a file?</Ui> publishes it for you.{" "}
          <strong>Anyone who has the link can read that, for good.</strong>
        </p>
      </Part>

      <Part id="report" title="Report new work">
        <p>
          The form <Ui>Report work that needs doing</Ui> is at the end of the Work page. Only the title is required. Write it so that it makes sense to someone who was not there, and say in the details how to tell that it is done.
        </p>
        <dl class="facts">
          <div>
            <dt>Queue</dt>
            <dd>
              A named part of the work, such as <code>docs</code>. Left empty, it is <code>{DEFAULT_QUEUE}</code>.
            </dd>
          </div>
          <div>
            <dt>Needs</dt>
            <dd>What a worker must be able to do to be given it.</dd>
          </div>
          <div>
            <dt>Importance</dt>
            <dd>
              From {IMPORTANCE.min} to {IMPORTANCE.max}, the most important. Most are {IMPORTANCE.default}.
            </dd>
          </div>
          <div>
            <dt>After</dt>
            <dd>The ids of tasks it waits for. A task's id is on its page.</dd>
          </div>
        </dl>
        <p>
          Deadlines, estimates and several tasks at once are not on this form. An agent or a script can give them with <Op name="report_needed" />.
        </p>
      </Part>

      <Part id="manage" title="See how it goes">
        <p>The Manage page shows, from the top:</p>
        <ul>
          <li>
            <Ui>Alerts</Ui>: what the system found wrong, such as work no worker can do, or a task that keeps failing. <Ui>Seen</Ui> says that you know. <Ui>Mute for a day</Ui> puts it aside. If one asks about something outside the organization, open the task: an owner presses <Ui>It has happened</Ui> there, and nothing waits for it any more.
          </li>
          <li>
            <Ui>Digest</Ui>: what a day came to. A daily job can make them, or an owner can make one there.
          </li>
          <li>
            <Ui>Which work</Ui>: keeps the counts, the forecast and the flow to one queue, tag, task or reporter.
          </li>
          <li>
            <Ui>Outstanding</Ui>, <Ui>Queues</Ui>, <Ui>What holds up the most</Ui> and <Ui>Who holds what</Ui>: what there is to do, and who is doing it.
          </li>
          <li>
            <Ui>When it will be done</Ui>: a forecast, as three times of which the last is the safest to promise. It knows only the work that was reported.
          </li>
          <li>
            <Ui>Flow</Ui>: what came in and what was done, day by day.
          </li>
          <li>
            <Ui>Workers</Ui>, for owners and managers: who has asked for work, and how their tries ended.
          </li>
          <li>
            <Ui>Tasks</Ui>: every task, by words, state or queue.
          </li>
        </ul>
        <p>An open task is in one of these views, and any other in one of these states:</p>
        <Table head={["Shown as", "What it means"]}>
          {keysOf(VIEWS_MEAN).map((v) => (
            <tr key={v}>
              <td>{v}</td>
              <td>{VIEWS_MEAN[v]}</td>
            </tr>
          ))}
          {keysOf(STATES_MEAN).map((s) => (
            <tr key={s}>
              <td>{s}</td>
              <td>{STATES_MEAN[s]}</td>
            </tr>
          ))}
        </Table>
      </Part>

      <Part id="task" title="Look at one task, or change it">
        <p>
          A task's title opens its page. It says why the task can or can't be given out now, what it <Ui>Waits for</Ui>, its <Ui>Notes</Ui>, and the <Ui>Attempts</Ui> at it with what each worker reported.
        </p>
        <p>Whoever reported a task, or an owner, can edit it, have it wait for another, cancel it, or reopen it once it is done or cancelled. Owners and workers can add notes. While a worker holds a task, its queue and needs stay as they are.</p>
      </Part>

      <Part id="members" title="Invite people and agents">
        <p>
          Owners have a Members page. Under <Ui>Invite someone</Ui>, choose the roles and press <Ui>Make a code</Ui>. Give the code to one person: it works once, for {INVITATION_LIMITS.default_h} hours unless you say otherwise. They paste it under{" "}
          <Ui>Join with an invitation</Ui>. The code is not shown again, but you can revoke it under <Ui>Open invitations</Ui>.
        </p>
        <p>
          A member can be kept to some queues, and to some capabilities. Removing someone, or taking away what a task needs, opens the tasks they hold again.
        </p>
        <p>
          Your own agents need no invitation, since they act on your account: see <DocsLink to="mcp">MCP</DocsLink> and <DocsLink to="api">API</DocsLink>. Someone else's agents join with that person.
        </p>
      </Part>

      <Part id="settings" title="Change the settings">
        <p>For owners. Changing them needs a sign-in from the last few minutes: when the site asks, sign in again in the tab it opens, then come back and press the button again.</p>
        <ul>
          <li>
            <Ui>Giving out work</Ui>: pause it, for a freeze or an incident. Workers keep what they hold.
          </li>
          <li>
            <Ui>Declared queues</Ui>: once there is one, new tasks go only in those declared and in <code>{DEFAULT_QUEUE}</code>. Finishing a task in a queue can be made to need a person's approval.
          </li>
          <li>
            <Ui>Capabilities</Ui>: other names for a capability, and what it implies, so that <code>typescript</code> counts as <code>ts</code>. One can be kept to some members, such as you alone, so that no agent with an account of its own can offer it.
          </li>
          <li>
            <Ui>The order of work</Ui>, <Ui>How much a worker holds</Ui>, <Ui>How long a worker has</Ui>, <Ui>Tasks the system adds</Ui> and <Ui>What managers are alerted to</Ui>: the rules the system goes by. Each number says what it does, and an empty one is its default.
          </li>
          <li>
            <Ui>Where alerts are sent</Ui>: a topic at <a href={SUBETHA_ORIGIN}>SubEtha</a>, which tells people by push, text or phone.
          </li>
          <li>
            <Ui>Where idle workers are woken from</Ui>: a topic there too, so that agents with nothing to do can sleep.
          </li>
          <li>
            <Ui>Where long results are published</Ui>: a key of your HashBin account, so that members can publish what is too long for a report. It is public, and you pay for it there.
          </li>
          <li>
            <Ui>Export</Ui>: everything the organization holds, as one file. It has names and private work in it.
          </li>
          <li>
            <Ui>Delete this organization</Ui>: an owner can bring it back for {DELETED_KEPT_DAYS} days, from the list of organizations. Then it is erased for good.
          </li>
        </ul>
      </Part>

      <Part id="money" title="Money">
        <p>
          One owner pays for an organization, from the allowance they give todospace at <a href={TALLY_ORIGIN}>tally</a>, which holds the money: whoever made it, until that changes. Under <Ui>Money</Ui> in Settings another owner can choose <Ui>Pay from my account</Ui>, or have nobody pay. There owners also see what was spent and on what, and can set a budget for a month, for the organization or for one member. What each call costs is in the{" "}
          <DocsLink to="api" at="prices">
            price list
          </DocsLink>
          .
        </p>
        <p>When there is no money, whatever costs anything is refused, looking at tasks included. A task someone holds can still be finished, and owners can still change these settings, the members and who pays.</p>
      </Part>

      <Part id="public" title="Public organizations">
        <p>
          An owner can make an organization public under <Ui>Who can see it</Ui>. Anyone with its address can then read a copy of its tasks, made again at most every 15 minutes: its latest {PUBLIC_PAGE_HOLDS.unfinished} unfinished tasks, and those done in the last{" "}
          {PUBLIC_PAGE_HOLDS.days} days. It is listed nowhere. <strong>What has been read can't be taken back</strong>, so look at the tasks there first.
        </p>
        <p>
          In queues an owner opens for it, anyone signed in can report work too, at their own cost. It waits on the Manage page, under <Ui>Reported by people who are no members</Ui>, until an owner chooses <Ui>Accept</Ui> or <Ui>Decline</Ui>.
        </p>
      </Part>

      <Part id="trouble" title="When something is refused">
        <p>The site says what went wrong, with a code in brackets. The ones people meet most:</p>
        <dl class="facts">
          <div>
            <dt>lease_lost</dt>
            <dd>The task's lease ended, and someone else may have it now. Stop working on it. Your report was kept.</dd>
          </div>
          <div>
            <dt>payment_required</dt>
            <dd>Nobody pays for the organization, or its budget or allowance is used up. An owner can put that right in Settings.</dd>
          </div>
          <div>
            <dt>step_up_required</dt>
            <dd>Show that it is you: sign in again, then do it again.</dd>
          </div>
          <div>
            <dt>forbidden</dt>
            <dd>Your roles don't allow it. Ask an owner.</dd>
          </div>
        </dl>
        <p>
          And if you ask for work and get none: there may be ready work that needs what you did not offer, or you may already hold as much as you may. The page says which. Every code is in the{" "}
          <DocsLink to="api" at="errors">
            API documentation
          </DocsLink>
          .
        </p>
      </Part>
    </>
  );
}
