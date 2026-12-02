# Ship

`{{prd}} ship <version>` runs five phases.

- **Only the user starts one,** never a dispatcher, orchestrator or loop.
- **First:** fill `CHANGELOG.md`'s `## Unreleased` (`### Changes a project may need to act on` first) from `git log <prev>..HEAD`; Risa's refuses it empty if `feat`/`fix`.
- **Phases:** `check`, `ship` (required), `smoke`, `notify`: hooks `shipCheck`, `ship`, `shipSmoke`, `shipNotify`, skipped if unset. Risa's tags a bump on `release/v<version>` after CI, then merges it. Built in last, `record`: a hub record; tells items' `notify` projects.
- **Hooks** get the version (argument, `RISA_SHIP_VERSION`); exit 0 passes; `key=value` lines are facts; `step=<text>` ones (the user's) end the report.
- **The record:** `.loops/.ships/<version>.json` (main checkout), per phase; one ship at a time. A rerun resumes at the first unpassed phase; `--from <phase>` reruns from it.
- **CI wait:** a phase refused as CI pending on a commit waits for its run (`--ci-wait <min>`, 60; 0 off), then reruns.
- **`--dry-run`** runs `check` alone, unrecorded. **The report** (an ask, topic `ship`): facts, skips, a failure's tail, how to resume. Exit 0 shipped, 1 failed, 2 refused.
