/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "spec-no-upstream",
      comment: "AGENTS.md (Map): @todospace/spec is the standalone contract and imports nothing from worker, ui or cli.",
      severity: "error",
      from: { path: "^spec/src" },
      to: { path: "^(worker|ui|cli)/" },
    },
    {
      name: "ui-only-through-spec",
      comment: "AGENTS.md (One operation list): the UI reaches the Worker only through @todospace/spec's client.",
      severity: "error",
      from: { path: "^ui/src" },
      to: { path: "^(worker|cli)/" },
    },
    {
      name: "cli-only-through-spec",
      comment: "AGENTS.md (Map): the CLI is generated from @todospace/spec and imports neither worker nor ui.",
      severity: "error",
      from: { path: "^cli/src" },
      to: { path: "^(worker|ui)/" },
    },
    {
      name: "worker-no-ui-or-cli",
      comment: "AGENTS.md (Map): the Worker imports the contract, never the UI or CLI.",
      severity: "error",
      from: { path: "^worker/src" },
      to: { path: "^(ui|cli)/" },
    },
    {
      name: "providers-only-from-adapters",
      comment: "AGENTS.md (Providers behind adapters): providers' own packages are used only in worker/src/providers (their types may be shared).",
      severity: "error",
      from: { path: "^worker/src", pathNot: "^worker/src/providers/" },
      to: { path: "node_modules/@devicebasedauth/|^worker/vendor/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "org-only-through-its-object",
      comment: "PLAN §6.1: an organization's data changes only inside its Durable Object, so the rest of the Worker calls it there (types may be shared).",
      severity: "error",
      from: { path: "^worker/src", pathNot: "^worker/src/(org|durable)/" },
      to: { path: "^worker/src/org/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "org-runs-inside-its-object",
      comment: "PLAN §6.1: organization code runs inside its Durable Object, so it uses neither the HTTP app, the runner, auth nor providers.",
      severity: "error",
      from: { path: "^worker/src/org/" },
      to: { path: "^worker/src/", pathNot: "^worker/src/(org|analysis)/|^worker/src/(errors|respond|ids|page|replay|stored|time)\\.ts$" },
    },
    {
      name: "analysis-is-pure",
      comment: "PLAN §14: analysis takes a snapshot and returns results, checked against spec/vectors, so it imports nothing else from the Worker.",
      severity: "error",
      from: { path: "^worker/src/analysis/" },
      to: { path: "^worker/src/", pathNot: "^worker/src/analysis/" },
    },
    {
      name: "no-circular",
      comment: "Import cycles hide architecture (cloudmail found 15 late; PLAN §14).",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "default"] },
  },
};
