# The project config and the core's line

A project's facts for the core (config, hooks), and the line between the two.

**Where:** `.risa/config.json`, else `risa.json` (not both); `config.mjs where` prints it. In `.risa/`, unset `paths.tierData`, `checkPlanRules`, `brakeList` or `quarantine` is `tiers.json`, `check-plan.json`, `brake-list.txt` or `quarantine.txt` there.

**The slice's own check:** `commands.testFile` runs a plan's `Check:` files, after `commands.staticCheck` (else `typecheck`), not the check hook.

**The inbox store:** an `inbox` group (`inbox.repo`, private; `inbox.file`, default `<name>.md`) replaces `paths.inbox`; only `backlog/inbox-store.mjs` touches its clone (`~/.risa/inbox-store/`, `RISA_INBOX_STORE`).

**A role** (`roles.<role>`): its `additions` follow its generic doc, but a `## <Heading>` naming one of the doc's ends that one (`CHANGELOG.md` names changed ones). `context.{soft,urgent,hard}`: the limits of an orchestrator, planner, backlog or inbox; `RISA_CONTEXT_*` beats them.
