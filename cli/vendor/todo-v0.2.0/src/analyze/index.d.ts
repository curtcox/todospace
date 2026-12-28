import type { Model, ModelTask } from "../model/task.js";

/** Adds what follows from the model, and its problems to diagnostics. today is YYYY-MM-DD. */
export function analyze(model: Model, today: string): Model<ModelTask & { children: string[] }>;
