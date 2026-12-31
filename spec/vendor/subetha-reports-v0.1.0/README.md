# SubEtha's problem reports client

`src/reports.js` is copied, unchanged, from https://subetha.us/sdk/v0.1.0/reports.js, as SubEtha's SDK releases it
([curtcox/subetha](https://github.com/curtcox/subetha), `sdk/js/src/reports`), so that nothing is loaded from another
origin. Its licence is in LICENSE. SHA256SUMS lists them, and `scripts/test/vendor.test.ts` checks it. `src/reports.d.ts` is
todospace's own: the bundle ships no types, and it has only what is used here.

It records in memory, removes what looks like a secret, seals a report to the operator's public key, and shows the dialog.
The Worker, the website and the CLI use it (docs/problem-reports.md).

To take a new version, copy it into a new folder, run
`shasum -a 256 LICENSE src/reports.js > SHA256SUMS` in it, check the types against what changed, and change the export in
`spec/package.json`.
