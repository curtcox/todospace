// Starts the server the tests use (scripts/src/local-worker.ts) and stops it after them.
import { startLocalWorker } from "@todospace/scripts/src/local-worker.ts";

export default async function globalSetup(): Promise<() => void> {
  const worker = await startLocalWorker();
  process.env.E2E_BASE_URL = worker.base;
  return () => {
    worker.stop();
  };
}
