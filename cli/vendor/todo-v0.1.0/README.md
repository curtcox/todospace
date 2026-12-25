# Todo's Tasklines parser

These files are copied, unchanged, from [curtcox/todo](https://github.com/curtcox/todo) at tag
v0.1.0, the version `pnpm run check:tasks` runs: only what reading a Tasklines file, and changing a line of it, takes. MIT
licence, in LICENSE. SHA256SUMS lists them, and `scripts/test/vendor.test.ts` checks it. The `.d.ts`
files are todospace's own: the parser ships no types.

To take a new version, copy the same files into a new folder, run
`find LICENSE src -name '*.d.ts' -prune -o -type f -print | sort | xargs sha256sum > SHA256SUMS` in it,
and check the types against what changed. Change the version in `check:tasks` too.
