import { Hono } from "hono";
import { SPEC_VERSION } from "@todospace/spec";
import type { Env } from "./env.ts";

export const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ ok: true, spec: SPEC_VERSION, environment: c.env.ENVIRONMENT }));
