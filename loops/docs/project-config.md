# The project config and the core's line

A project's config and hooks.

**Where:** `.risa/config.json`, else `risa.json` (not both); in `.risa/`, unset `paths.{tierData,checkPlanRules,brakeList,quarantine}` are `tiers.json`, `check-plan.json`, `brake-list.txt`, `quarantine.txt` there.

**Slice check:** `staticCheck` (or `typecheck`), then `testFile` on `Check:` files, else `affectedTests` on the diff.

**Pin:** from a release, `risaVersion` runs `~/.risa/releases/v<pin>` or refuses, naming `risa install <pin>` (`ask`, `asks` run).

**Inbox store:** `inbox.repo` (private; `inbox.file`: `<name>.md`) replaces `paths.inbox`; cloned to `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): `additions` follow its generic doc; a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: long-lived sessions' limits; `RISA_CONTEXT_*` wins.

**Stale stacks:** `hooks.migrationsBehind <dir>` fails when its stack trails the migrations; `serve`, browser checks, `recover`'s restarts refuse, naming `commands.datastoreReset`.

**Batched landings:** land.batchWindow (minutes) queues prd/ landings for a window; one CI run on their merged candidate lands them all, and a failing batch lands each alone.
