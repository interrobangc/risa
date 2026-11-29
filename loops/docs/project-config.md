# The project config and the core's line

A project's facts for the core (config, hooks), and the line between the two.

**Where:** `.risa/config.json`, else `risa.json` (not both). In `.risa/`, unset `paths.tierData`, `checkPlanRules`, `brakeList` or `quarantine` is `tiers.json`, `check-plan.json`, `brake-list.txt` or `quarantine.txt` there.

**The slice's own check:** `commands.testFile` runs a plan's `Check:` files, after `commands.staticCheck` (else `typecheck`).

**The pin:** run from a release, `risaVersion` runs `~/.risa/releases/v<pin>`, or refuses naming `risa install <pin>` (`ask`, `asks` run).

**The inbox store:** an `inbox` group (`inbox.repo`, private; `inbox.file`, default `<name>.md`) replaces `paths.inbox`; its clone is `~/.risa/inbox-store/` (`RISA_INBOX_STORE`).

**A role** (`roles.<role>`): its `additions` follow its generic doc, but a `## <Heading>` naming one of the doc's ends that one. `context.{soft,urgent,hard}`: a long-lived session's limits; `RISA_CONTEXT_*` beats them.

**Stale stacks:** `hooks.migrationsBehind <dir>` exits non-zero, with a line naming what's missing, when that checkout's stack trails the repo's migrations; `serve`, the browser checks and `risa recover`'s server restarts then refuse, naming `commands.datastoreReset`.
