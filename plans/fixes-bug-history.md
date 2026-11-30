# History: fixes-bug

> Older hand-offs moved out of the plan's _Status_ ([`fixes-bug-plan.md`](fixes-bug-plan.md)).

**Wave 1** (slices 1–5, RISA-241/980/991/1001): landed 2026-11-28 in main as 3598122 (PR #13, tier none). RISA-985 closed at triage (a489eef already fixed it).

**Wave 2** (slices 6–9, RISA-1023/1024/1039/1049): landed 2026-11-28 in main as 5767dfb (PR #27, tier unit, run 46154596385); Codex's P2 (CI fetches no tags) is RISA-1054 (fixes-tooling). Caretook's backlog session told 5767dfb has RISA-1049.

**Wave 3** (slices 10–11, RISA-1061/1063): landed 2026-11-28 in main as 6f1daaa (PR #30, tier none); Codex's P2 became RISA-1064.

**Wave 4** (slices 12–13, RISA-1064/1065): landed 2026-11-28 in main as acb0975 (PR #33, tier none, Codex clean); to-test file `to-test/2026-11-28-1123-fixes-bug.md`.

**Wave 5** (slices 14–15, RISA-1070/1082): landed 2026-11-28 in main as 3aa2773 (PR #40, tier unit, run 46179562703, Codex clean); to-test file `to-test/2026-11-28-1415-fixes-bug.md`.

**Wave 6** (slices 16–25, RISA-1050/1077/1078/1079/1080/1081/1083/1084/1086/1087): landed 2026-11-28 in main as 790a082 (PR #43, tier unit, run 46183871215, Codex clean; unsynced tip, main's 5 commits shared no file); to-test file `to-test/2026-11-28-1506-fixes-bug.md`; report a73 filed. Slice 22 needed one fix after the first CI run (inbox prompt tests; its size limit is now 2200 characters). Caretook's backlog session (Adm Marcus) told 790a082 has RISA-1050 and that the warning reads only `risaVersion` in risa.json.

**Wave 7** (slices 26–29, RISA-1089/1090/1091/1094): landed 2026-11-28 in main as bfa6d6d (PR #49, tier unit, run 46191929759; unsynced tip, main's 1 commit shared no file); to-test file `to-test/2026-11-28-1639-fixes-bug.md`; report filed. Codex's P2 became RISA-1098. `risa init` still writes no `AGENTS.md` (it prints the step).

## Waves 8–11 (moved from Status, 2026-11-29)

**Wave 8** (slice 30, RISA-1098): landed 2026-11-28 in main as 284d251 (PR #52, tier none); to-test file `to-test/2026-11-28-1737-fixes-bug.md`. New file `loops/run-group.mjs`: a test fixture that copies the dispatcher's modules must include it.

**Wave 9** (slices 31–34, RISA-1097/1100/1099/1104): landed 2026-11-28 in main as b4b57d6 (PR #55, tier unit, run 46200075368; Codex out of credits, so `--no-review`; unsynced tip, main's 2 commits shared no file); to-test file `to-test/2026-11-28-1814-fixes-bug.md`; report filed. RISA-1104 fixed wave 8's Linux-only failure of `loops/dispatch-lock.test.mjs` (landed at tier none on a macOS check).

**Wave 10** (slice 35, RISA-1106): landed 2026-11-28 in main as 4d4ea0b (PR #58, tier unit, run 46206420486; Codex clean on 6fea222); to-test file `to-test/2026-11-28-1934-fixes-bug.md`; report filed. The tier proposal was none; unit was chosen because wave 8's tier-none landing left main's Linux CI red. `loops/peers.mjs` reads a project's config through `configIn()` (either form).

**Wave 11** (slice 36, RISA-1108): landed 2026-11-28 in main as 8e5daed (PR #59, tier unit, run 46207369768; Codex clean on f2fb4ef); to-test file `to-test/2026-11-28-1946-fixes-bug.md`; report filed. The tier proposal was none; unit was chosen (a `backlog/*.mjs` change). `storeProjects` locates each repo's config with `configIn()` (either form).

**Wave 12** (slices 37–39, RISA-1111/1139/1113): landed 2026-11-29 in main as decd02f (PR #75, tier unit, run 46226953319; Codex clean on 47ca3e5 after two findings filed as RISA-1156/1157; unsynced tip, main's 1 commit shared no file); to-test file `to-test/2026-11-29-0007-fixes-bug.md`; report filed. Follow-up for a later topic: the inbox and backlog prompts, `loops/context.mjs`'s `messagesNote`, `loops/prd.sh`'s message usage and `loops/docs/inbox.md` could say a session can message its own project (hot for usage-aware-drain now).

**Wave 13** (slices 40–42, RISA-1156/1157/1151): landed 2026-11-29 in main as 7373ce1 (PR #76, tier unit, run 46228894586, Codex clean on 47c8215; synced first); to-test file `to-test/2026-11-29-0028-fixes-bug.md`; report a135. No docs to fold.

## Waves 8–25 (moved from _Status_ 2026-11-29)

Waves 8–12 (slices 30–39) landed 2026-11-28/29; their lines are in the history too. A fixture copying the dispatcher's modules must include `loops/run-group.mjs`; `loops/peers.mjs` and `storeProjects` read a project's config through `configIn()` (either form).

Wave 13 (slices 40–42) landed 2026-11-29 as 7373ce1 (PR #76).

Waves 14–17 (slices 43–55) landed 2026-11-29 through PRs #79, #81, #86 and #96, all at tier unit (16 and 17 `--no-review`: Codex out of credits); their to-test files are in `to-test/`. Folded into `loops/docs/ship.md` and `loops/docs/machinery.md`. RISA-1173 (main's backlog-lock race) was filed from wave 16. A possible later item from slice 54: the dispatcher re-execs only on a changed `.mjs` code hash, so a `.sh`-only release keeps old dispatcher code.

Waves 18–21 (slices 56–60, RISA-1178/1179/1183/1184/1186) landed 2026-11-29 in main through PRs #100, #103, #109 and #116, all at tier unit and `--no-review` (Codex out of credits); to-test files in `to-test/`. Folded into `loops/docs/project-config.md`, `loops/docs/machinery.md` and `loops/docs/hotfix.md`. Filed RISA-1188 (fixes-tooling).

Waves 22–24 (slices 61–63, RISA-1187/722/1192) landed 2026-11-29 in main as 201aee4, 0f20141 and ef39d01 through PRs #119, #124 and #130, all at tier unit and `--no-review` (Codex out of credits); to-test files in `to-test/`; no doc folds (the code comments record them).

**Wave 25** (slices 64, 65; RISA-1197, RISA-1200): landed 2026-11-29 in main as 0b9c35d0 through PR #161 (tier unit, run 46320740514 on eb18fc56; Codex out of credits, so landed `--no-review`, unreviewed; unsynced tip, main's 1 commit shared no file); to-test file `to-test/2026-11-29-1809-fixes-bug.md`; report filed. Slice worktrees removed. No doc fold: no doc describes bye's or land's gone-worktree handling or the landed guard's no-table case; the comments in `loops/lib.sh`, `loops/bye.mjs` and `loops/landed.mjs` record them. Both items came from caretook, which wants word when they ship: the backlog session (Adm Komack) was asked to tell it at the release tag carrying 0b9c35d0. Filed RISA-1205 (fixes-bug, triaged): `risa rm` refuses a plan with no slice table and needs a worktree to land a docs tail.
