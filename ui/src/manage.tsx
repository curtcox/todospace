// The manager page (PLAN §8.1): what is wrong or outstanding, how it goes and will go, who works, and the
// tasks, each a panel with a file of its own; or one task.
import { useComputed, useSignal } from "@preact/signals";
import { rolesGive, type AlertView, type Outstanding } from "@todospace/spec";
import { useEffect, useRef } from "preact/hooks";
import { Alerts } from "./alerts.tsx";
import { DigestPanel } from "./digest.tsx";
import { FlowPanel, type FlowOf } from "./flow.tsx";
import { ForecastPanel } from "./forecast.tsx";
import { Offered } from "./offered.tsx";
import { attempt } from "./forms.ts";
import { OutstandingPanels } from "./outstanding.tsx";
import { useChanges } from "./parts.tsx";
import { opened } from "./route.ts";
import { client, current, org } from "./session.ts";
import { TaskPage } from "./task.tsx";
import { Tasks } from "./tasks.tsx";
import { Filter, type Which } from "./which.tsx";
import { Workers } from "./workers.tsx";

const REFRESH_MS = 15_000;

export function Manage() {
  return opened.value === null ? <Overview /> : <TaskPage key={opened.value} id={opened.value} />;
}

function Overview() {
  const alerts = useSignal<readonly AlertView[]>([]);
  const outstanding = useSignal<Outstanding | null>(null);
  const now = useSignal(Date.now());

  /** Which work is shown, and which was asked for last: a reply about any other comes too late. */
  const which = useSignal<Which>({});
  const wanted = useRef<Which>(which.value);
  const flowOf = useComputed<FlowOf>(() => {
    const { worker: _, ...rest } = which.value;
    return rest;
  });

  const load = async () => {
    const asked = wanted.current;
    const call = { organization: org.value };
    const [counts, wrong] = await Promise.all([client.value.call("get_outstanding", { ...asked, ...call }), client.value.call("list_alerts", call)]);
    if (wanted.current !== asked) return;
    which.value = asked;
    outstanding.value = counts;
    alerts.value = wrong.alerts;
    now.value = Date.now();
  };
  const { change, say, message } = useChanges(load);
  const show = (next: Which) =>
    attempt(say, async () => {
      wanted.current = next;
      try {
        await load();
        say("");
      } catch (e) {
        // Refused: the page stays about what it shows.
        if (wanted.current === next) wanted.current = which.value;
        throw e;
      }
    });
  useEffect(() => {
    const refresh = () =>
      attempt(say, async () => {
        await load();
        say("");
      });
    const t = setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      clearInterval(t);
    };
  }, []);

  const o = outstanding.value;
  return (
    <>
      {message}
      <Alerts alerts={alerts.value} now={now.value} change={change} />
      <Offered count={o?.by_state.find((s) => s.state === "reported")?.count ?? 0} change={change} />
      <DigestPanel />
      <Filter which={which} show={show} />
      {o && <OutstandingPanels of={o} now={now.value} />}
      <ForecastPanel of={flowOf} />
      <FlowPanel of={flowOf} />
      {rolesGive(current.value?.roles ?? [], "events:read") && <Workers />}
      <Tasks />
    </>
  );
}
