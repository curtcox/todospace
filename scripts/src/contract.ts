// ^tools-contract: the OpenAPI document the Worker serves at /openapi.json passes Redocly's
// recommended rules. The library lints in process, so nothing is sent anywhere (its CLI reports
// usage by default). Warnings fail too: the document is generated, so every one is ours to fix.
import { createConfig, lintFromString } from "@redocly/openapi-core";
import { NAMESPACE, OPERATIONS, SPEC_VERSION, openApi } from "@todospace/spec";

export async function contract(): Promise<string[]> {
  const doc = openApi(OPERATIONS, { serverUrl: "https://todospace.test", version: SPEC_VERSION, namespace: NAMESPACE });
  const config = await createConfig({ extends: ["recommended"] });
  const problems = await lintFromString({ source: JSON.stringify(doc, null, 2), absoluteRef: "openapi.json", config });
  return problems.map((p) => `openapi.json${p.location[0]?.pointer?.replace(/^#/, "") ?? ""}: ${p.message} (${p.ruleId}, ${p.severity})`);
}
