# Ship

`{{prd}} ship <version>` runs four phases.

- **Only the user starts one,** never a dispatcher, orchestrator or loop.
- **First:** fill `CHANGELOG.md`'s `## Unreleased` (`### Changes a project may need to act on` first) from `git log <prev>..HEAD`; Risa's refuses it empty if `feat`/`fix`.
- **Phases:** `check`, `ship` (required), `smoke`, `notify`: hooks `shipCheck`, `ship`, `shipSmoke`, `shipNotify`; a missing optional one skips. Risa's tags a bump on `release/v<version>` after CI, then merges it.
- **Hooks** get the version (argument, `RISA_SHIP_VERSION`); exit 0 passes; `key=value` lines are facts; `step=<text>` ones, steps left to the user, end a shipped report and the output in phase order.
- **The record:** `.loops/.ships/<version>.json` (main checkout), per phase; one ship a project at a time. A rerun resumes at the first unpassed phase; `--from <phase>` reruns from it, finished or not.
- **`--dry-run`** runs `check` alone, unrecorded. **The report** (an ask, topic `ship`): facts, skips, a failure's last lines, how to resume. Exit 0 shipped, 1 failed, 2 refused.
