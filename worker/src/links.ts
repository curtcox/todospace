// Addresses of the website's pages (ui/src/route.ts), for messages that lead to them.
import { MANAGE_PAGE } from "@todospace/spec";
import type { Env } from "./env.ts";

/** Where managers see alerts. */
export const alertsPage = ({ PUBLIC_URL }: Env): string => new URL(MANAGE_PAGE, PUBLIC_URL).href;
