# Ship

`{{prd}} ship <version>` runs five phases.

- **Who starts one:** the user (by hand, or a `risa-tag` proposal's yes: a ship task the live coordinator opens, else the dispatcher); or the coordinator, for an urgent fix alone, where hooks deploy nothing: the next patch, nothing breaking since the last tag, `--by coordinator --for <id>` (a landed `fixes-urgent` item or agent-started hotfix's), the rest of the trunk along, its report to the user; never a dispatcher, orchestrator or loop.
- **First:** `CHANGELOG.md`'s `## Unreleased`, act-on changes first, from the commits since the last tag (`git log <prev>..HEAD`): filled by hand, kept; empty, Risa's ship drafts it, formats it, commits it `docs(release)` on the release branch and checks it.
- **Phases:** `check`, `ship` (required), `smoke`, `notify`: hooks `shipCheck`, `ship`, `shipSmoke`, `shipNotify`, skipped if unset. Risa's tags a bump on `release/v<version>` after CI, then merges. Built in last, `record`: a hub record (its `safe` mark: `risa release`; pin bumps take only safe ones, at home, retried hourly); tells items' `notify` projects.
- **Hooks** get the version (argument, `RISA_SHIP_VERSION`); exit 0 passes; `key=value` lines are facts; `step=<text>` ones (the user's) end the report.
- **The record:** `.loops/.ships/<version>.json` (main checkout), per phase; one ship at a time, `.ships/.lock` while one runs (no trunk pushes). A rerun resumes at the first unpassed phase, or `--from <phase>`.
- **Every machine follows:** `risa install` waits (75) on a busy machine and reinstalls autostart. Each dispatcher moves a release link to the hub's newest Risa release, never while a check or landing runs, one mover per machine, retried hourly, signalled at the third failure. Off: `"followReleases": false` (machine config) or `RISA_MOVE=off`.
- **CI wait:** a phase refused as CI pending waits for its run (`--ci-wait <min>`, 60; 0 off).
- **`--dry-run`** runs `check` alone, unrecorded. **The report** (an ask, topic `ship`): facts, skips, a failure's tail, how to resume. Exit 0 shipped, 1 failed, 2 refused.

**The tag proposal** (Risa's dispatcher) asks once the newest untagged fix (a `bug` or `notify` item) is an hour on `main`; "Not yet" waits for another.
