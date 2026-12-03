# Ship

`{{prd}} ship <version>` runs five phases.

- **Only the user starts one,** never an agent.
- **First:** fill `CHANGELOG.md`'s `## Unreleased` (its act-on section first) from `git log <prev>..HEAD`; Risa's refuses it empty if `feat`/`fix`.
- **Phases:** `check`, `ship` (required), `smoke`, `notify`: hooks `shipCheck`, `ship`, `shipSmoke`, `shipNotify`, skipped if unset. Risa's tags a bump on `release/v<version>` after CI, then merges. Built in last, `record`: a hub record (its `safe` mark: `risa release`; pin bumps take only safe ones, at home, retried hourly); tells items' `notify` projects.
- **Hooks** get the version (argument, `RISA_SHIP_VERSION`); exit 0 passes; `key=value` lines are facts; `step=<text>` ones (the user's) end the report.
- **The record:** `.loops/.ships/<version>.json` (main checkout), per phase; one ship at a time. A rerun resumes at the first unpassed phase, or `--from <phase>`.
- **Every machine follows:** `risa install` waits (75) on a busy machine and reinstalls autostart. Each dispatcher moves a release link to the hub's newest Risa release, never while a check or landing runs, one mover per machine, retried hourly, signalled at the third failure. Off: `"followReleases": false` (machine config) or `RISA_MOVE=off`.
- **CI wait:** a phase refused as CI pending waits for its run (`--ci-wait <min>`, 60; 0 off).
- **`--dry-run`** runs `check` alone, unrecorded. **The report** (an ask, topic `ship`): facts, skips, a failure's tail, how to resume. Exit 0 shipped, 1 failed, 2 refused.
