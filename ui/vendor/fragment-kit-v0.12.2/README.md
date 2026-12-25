# Fragment Kit's callbacks

These files are copied, unchanged, from Fragment Kit 0.12.2, in
[curtcox/Tools-for-pages-with-state-in-URL-fragments](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments)
(`demo/vendor/fragment-kit-v0.12.2`): only what answering a `#r1.` request takes. MIT licence, in
LICENSE. SHA256SUMS lists them, and `scripts/test/vendor.test.ts` checks it. `callbacks.d.ts` is
todospace's own: the kit ships no types.

To take a new version, copy the same files into a new folder, run
`find LICENSE src -name '*.d.ts' -prune -o -type f -print | sort | xargs shasum -a 256 > SHA256SUMS`
in it, and check the types against what changed.
