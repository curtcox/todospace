// The part of SubEtha's problem reports client that todospace uses.
export interface ReportKey {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}
export interface ReporterOptions {
  app: string;
  version?: string;
  topic?: string | null;
  key?: ReportKey | null;
  relay?: string;
  page?: () => string;
  /** Where the sender's random name for the topic is kept. */
  storage?: { getItem(name: string): string | null; setItem(name: string, value: string): void } | null;
  fetch?: typeof fetch;
}
/** A finished report. Its text is exactly what is sealed and sent. */
export interface BuiltReport {
  id: string;
  text: string;
}
export declare class ReportSendError extends Error {
  readonly code: string;
  readonly retryAfterS: number | null;
}
export declare class Reporter {
  constructor(options: ReporterOptions);
  readonly enabled: boolean;
  configure(options: Partial<ReporterOptions>): void;
  step(what: string, detail?: Record<string, string | number | boolean | null | undefined>): void;
  error(e: unknown, extra?: { requestId?: string | null }): void;
  request(r: { method?: string; url: string; status?: number; code?: string | null; requestId?: string | null }): void;
  build(note?: string): BuiltReport;
  send(built: BuiltReport): Promise<{ id: string; expires: number }>;
}
export interface DialogOptions {
  readers?: string;
  days?: number;
}
/** Shows what would be sent, and sends it if the person says so. */
export declare function openReportDialog(reporter: Reporter, options?: DialogOptions): Promise<string | null>;
/** Offers the dialog in a corner, once at a time, until it is declined. */
export declare function offerReport(reporter: Reporter, options?: DialogOptions): void;
/** Hands over the page's uncaught errors. */
export declare function watchErrors(reporter: Pick<Reporter, "error">, options?: { offer?: () => void }): () => void;
