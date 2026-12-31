// "Report a problem" (docs/problem-reports.md). What a page did is remembered here in memory: which pages were shown, how each
// call ended, and where in the program an error was. Never what was typed or shown. Nothing is sent until the person has
// seen all of it, in SubEtha's dialog, and presses Send.
import { signal } from "@preact/signals";
import { SERVICE_NAME, errorForReport, routerPath, type EndedCall, type ReportsTo } from "@todospace/spec";
import { Reporter, offerReport, openReportDialog, watchErrors } from "@todospace/spec/reporter";

/** The first word of the address: the rest may name a task or an organization. */
const reporter = new Reporter({ app: `${SERVICE_NAME} at ${location.host}`, page: () => `/${location.pathname.split("/")[1] ?? ""}` });
const dialog = { readers: `the people who run ${location.host}`, days: 0 };

/** Whether this instance's operator takes reports. */
export const takesReports = signal(false);
/** Whether something went wrong before that was known. */
let waiting = false;

function offer(): void {
  if (takesReports.value) offerReport(reporter, dialog);
  else waiting = true;
}

/** Where reports go, as the instance says. */
export function takeReports(settings: ReportsTo | null | undefined): void {
  if (!settings) return;
  const { to, relay, release } = settings;
  reporter.configure({ topic: to.topic, key: to.key, relay, version: release });
  dialog.days = to.days;
  takesReports.value = true;
  if (waiting) offer();
  waiting = false;
}

export const reportProblem = (): void => {
  void openReportDialog(reporter, dialog);
};

export const pageShown = (page: string): void => {
  reporter.step("page shown", { page });
};

/** How a call ended. One that failed for a fault here, and not for want of a connection, is worth a report. */
export function callEnded({ method, path, status, code, requestId }: EndedCall): void {
  reporter.request({ method, url: routerPath(path), code: code ?? null, requestId, ...(status === undefined ? {} : { status }) });
  if (navigator.onLine && (status === undefined || status >= 500)) offer();
}

watchErrors(
  {
    error: (e) => {
      reporter.error(errorForReport(e));
    },
  },
  { offer },
);
