# Plan: flavor-packs

> Source PRD: [`plans/flavor-packs-prd.md`](flavor-packs-prd.md). User-story numbers (US) refer to it. Items RISA-1044, RISA-1045, RISA-1046, RISA-1047. Topic `flavor-packs`.

## Status

**From the user:** none yet.

**Landing mode:** run everything through (started run-through by the dispatcher, 2026-11-28).

**Open:** the slice check's tooling step fails on main's project data (`paths.inbox` points at the removed `plans/inbox.md`): RISA-1132 (fixes-bug-urgent), not ours; slice 1's own tests passed (30).

**Wave 1 landed** in main as 918fffa (PR #66, tier none; slices 1 and 2, slice 2 pulled in to answer Codex's P2 on `isCaptain`). RISA-1044 done; report filed; slice worktrees removed. **Wave 2 landed** in main as a5dc1b3 (PR #68, tier none, Codex clean on a3e8ecc; slice 3; landed on an unsynced tip, main's 5 commits shared no file). Gate: `pnpm test` green after a rerun of 26 load-flake files (450/450). RISA-1045 ready; report filed; flavor-packs-3 removed. No docs to fold (the packs are data; the docs name `FLAVORS` generically). **Wave 3 (2026-11-28):** synced (up to date), RISA-1046 and RISA-1047 claimed, slice 4 (sonnet) handed off at d1ac138 (own tests 57 passed; the check's tooling step hit RISA-1132's missing `plans/inbox.md`, not ours) and merged as a85cc7d; tier none, gate `pnpm test` green (2981/2981). PR #70 open, Codex review waiting. Then land and `risa rm flavor-packs`.

**Models:** slice 1 opus (real logic: per-entry rank, the invariants test); slices 2, 3, 4 sonnet (the plan's `Model:`).

| Slice | Wave | State            | Merge into `prd/flavor-packs` |
| ----- | ---- | ---------------- | ----------------------------- |
| 1     | 1    | landed (918fffa) | b8297ba                       |
| 2     | 1    | landed (918fffa) | 61f66b2                       |
| 3     | 2    | landed (a5dc1b3) | 58a7858                       |
| 4     | 3    | merged           | a85cc7d                       |

**Backlog:** claim RISA-1044 as slice 1 starts, RISA-1045 as slice 3 starts, RISA-1046 and RISA-1047 as slice 4 starts; each is `done` when its slice lands.

## Architectural decisions

- **The flavor module is the only code that knows the packs.** Every pack is data in its table; no other module names a pack. The machine config's validation reads `FLAVORS` and needs no change.
- **One invariants test holds every pack.** A data-only slice adds its pack and the test checks it with no new case; the slice updates only the existing `FLAVORS` and refusal-message expectations.
- **The names are the PRD's.** _The packs_ lists every pool, rank, short form, address and log. A slice builds them as written; it swaps a name only if the invariants test refuses it, and says which in its hand-off.
- **Hermetic tests:** temp folders for session records and `RISA_MACHINE_CONFIG`, as the existing flavor and captain tests do. No test reads the real `~/.risa`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the per-entry backlog rank, the invariants test, the Galactica pack). Wave 2 runs slices 2 and 3 at once (slice 2 owns `loops/captain.mjs` and its test; slice 3 owns `loops/flavor.mjs` and its test). Wave 3 is slice 4 (after 3: the same two files).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's hot files are `loops/flavor` and `loops/captain`. No running topic holds either (`usage-aware-drain` holds `loops/machine`, which no slice touches; `fixes-bug` holds `loops/peers`).
- **Priority:** very low, the user's word; row order is the brake.

## Slice 1: Mixed-rank backlog pools, the pack invariants, and Galactica

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: loops/flavor.test.mjs

**User stories:** US 1, 6, 8.

**Build:** PRD _Implementation decisions_, _The flavor module_ and _The packs_ (`galactica`). `loops/flavor.mjs` `sessionPersona`: for the backlog role, a name found in the pack's backlog pool wears that entry's rank; any other one-word name keeps the pool's first rank, as today. `loops/flavor.mjs` `PACKS`: the `galactica` entry (address, log, `short`, all seven roles) exactly as _The packs_ lists it, after `starfleet` and before `none`. `loops/flavor.test.mjs`: a new `describe("every pack")` looping over `FLAVORS` but `none` with the checks of PRD _Testing decisions_ (its first bullet); the `FLAVORS` and `machineProblems` expectations take `galactica`.

**Acceptance criteria:**

- Unit test (`loops/flavor.test.mjs`): every pack but `none` passes the invariants (address, every role's pool non-empty, single-word letter names distinct across roles, title-case ranks, one-word short forms distinct within the pack, `personaOfLabel` reads both label forms of every entry back, `flavorLine` names the address).
- Same file, in the invariants loop: `sessionPersona("backlog", name, flavor)` wears each backlog entry's own rank, for every entry of every pack (the mixed-rank packs arrive in slices 3 and 4 and are checked by the same loop); an off-pool one-word name (`Picard` under `galactica`) keeps the pool's first rank.
- Same file: `galactica`'s backlog is Commanders (Adama, Cain, Fisk, Garner), its address `Admiral`; `machineProblems` accepts `flavor: "galactica"`; the starfleet tests pass unchanged.

**Blocked by:** nothing. **Blocks:** 2, 3.

## Slice 2: The backlog's last name under every pack

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/captain.test.mjs · Model: sonnet

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _The captain module_. `loops/captain.mjs` `isCaptain`: true for a string in `CAPTAINS` or in any pack's backlog names (`namesOf("backlog", f)` for each of `FLAVORS`), import `FLAVORS` from `./flavor.mjs`. Nothing else in the module changes: `lastCaptain` and `wornBy` already call it.

**Acceptance criteria:**

- Unit test (`loops/captain.test.mjs`): `isCaptain` takes `Adama` (galactica) as well as `Ross` and `Picard`, and refuses `Starbuck` (a galactica captain) and a non-string; a record whose remote is `Adama` gives `lastCaptain` `Adama`, and `pickCaptain("Adama", random, "galactica")` never returns `Adama` over every fixed random value in the pool's range; `wornBy("backlog", { kind: "backlog", remote: "Adama" })` is `Adama`.
- The existing captain tests pass unchanged.

**Blocked by:** 1. **Blocks:** nothing.

## Slice 3: The four Star Wars packs

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/flavor.test.mjs · Model: sonnet

**User stories:** US 2, 3, 6.

**Build:** PRD _The packs_ (`rebel`, `jedi`, `empire`, `starwars`). `loops/flavor.mjs` `PACKS`: the four entries exactly as listed (address, log, `short`, all seven roles; the empire's backlog has `Grand Admiral Thrawn` before its Admirals), after `galactica` and before `none`. `loops/flavor.test.mjs`: the `FLAVORS` and `machineProblems` refusal-message expectations take the four names.

**Acceptance criteria:**

- Unit test (`loops/flavor.test.mjs`): the invariants pass for all four; `sessionPersona("backlog", "Thrawn", "empire")` is `Grand Admiral Thrawn` and `shortLabel` of it `GAdm Thrawn`; the mixed pack's plan pool is Jedi Masters and its inbox droids.

**Blocked by:** 1. **Blocks:** 4.

## Slice 4: Dune and Lord of the Rings

Stack: no · Reads: none · Tests: unit · Blocked by: 3 · Check: loops/flavor.test.mjs · Model: sonnet

**User stories:** US 4, 5, 6.

**Build:** PRD _The packs_ (`dune`, `middle-earth`). `loops/flavor.mjs` `PACKS`: the two entries exactly as listed, after `starwars` and before `none`. `loops/flavor.test.mjs`: the `FLAVORS` and refusal-message expectations take the two names.

**Acceptance criteria:**

- Unit test (`loops/flavor.test.mjs`): the invariants pass for both; `sessionPersona("backlog", "Elrond", "middle-earth")` is `Lord Elrond` and `"Radagast"` is `Wizard Radagast`; `flavorLine` under `dune` names `Padishah Emperor` and the `chronicle`.

**Blocked by:** 3. **Blocks:** nothing.
