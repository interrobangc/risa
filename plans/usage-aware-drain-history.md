# History: usage-aware-drain

Finished-wave history moved out of [the plan](usage-aware-drain-plan.md)'s _Status_ by `risa status-trim usage-aware-drain`, the newest trim first.

## Trimmed 2026-11-29

**Slice 2 hand-off (34267b6):** its three test files pass; its slice check failed on 3 tests in files it didn't touch (`ask.test.mjs`, `home.test.mjs`, `stack.test.mjs`, at load 18.5), which pass alone: the wave's CI run decides. For later slices: `loops/account.mjs` must never statically import `host.mjs` or a module that imports it (`usage.mjs`, `drain.mjs`, `context.mjs`): `host.mjs` requires `account.mjs`, so it loads them lazily. Merged, status already uses slice 1's `planOf` and `drainLineFor` (it takes the plan object, as slice 2 guessed); A repo pin naming folders only for other roles still pins this role to the default folder, so a swap doesn't move it.
