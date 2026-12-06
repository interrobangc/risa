// lint-rules.mjs: Risa's local ESLint plugin, two rules over test files
// (eslint.config.mjs turns them on for *.test.mjs).
//   risa/run-group: a test starts child processes through runGroup or
//     spawnGroup (loops/test-temp.mjs), so nothing outlives a killed test; an
//     import or require of node:child_process is flagged.
//   risa/fixture-copy: a test copies loops/ and backlog/ through copyLoops,
//     copyLoopsFolders or copyBacklog, never a list of its own; a copyFileSync,
//     cpSync or cp call whose arguments hold a "loops" or "backlog" path
//     literal, or a for-of variable over an array holding one, is flagged.
// KNOWN_EXCEPTIONS lists the test files that broke each rule when it landed;
// the config turns the rule off for them. The list only shrinks.

const CHILD_PROCESS = new Set(["node:child_process", "child_process"]);
const COPY_CALLS = new Set(["copyFileSync", "cpSync", "cp"]);

/** @param {unknown} value */
const isFixturePath = (value) =>
  typeof value === "string" &&
  (value === "loops" || value === "backlog" || value.startsWith("loops/") || value.startsWith("backlog/"));

/**
 * Whether a node, or any node under it, is a string literal naming loops/ or
 * backlog/ (a template literal counts by its fixed parts' first piece). An
 * identifier counts by what `bound` returns for it: the array entries a for-of
 * walks it through.
 * @param {any} node
 * @param {(id: any) => any[]} bound
 * @returns {boolean}
 */
const holdsFixturePath = (node, bound) => {
  if (!node || typeof node.type !== "string") return false;
  if (node.type === "Literal") return isFixturePath(node.value);
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return isFixturePath(node.quasis[0]?.value.cooked);
  if (node.type === "Identifier") return bound(node).some((entry) => holdsFixturePath(entry, () => []));
  for (const [key, child] of Object.entries(node)) {
    if (key === "parent" || key === "loc" || key === "range") continue;
    if (key === "key" && node.type === "Property" && !node.computed) continue;
    if (key === "property" && node.type === "MemberExpression" && !node.computed) continue;
    const kids = Array.isArray(child) ? child : [child];
    if (kids.some((kid) => holdsFixturePath(kid, bound))) return true;
  }
  return false;
};

/**
 * The variable an identifier names, from the scope it is read in outward.
 * @param {any} scope
 * @param {string} name
 */
const findVariable = (scope, name) => {
  for (let s = scope; s; s = s.upper) {
    const found = s.set.get(name);
    if (found) return found;
  }
  return undefined;
};

/**
 * The entries of an array literal, or of the const array an identifier names.
 * @param {any} scope
 * @param {any} node
 * @returns {any[]}
 */
const arrayEntries = (scope, node) => {
  if (node?.type === "ArrayExpression") return node.elements;
  if (node?.type !== "Identifier") return [];
  const def = findVariable(scope, node.name)?.defs[0];
  if (def?.type !== "Variable" || def.parent.kind !== "const") return [];
  return def.node.init?.type === "ArrayExpression" ? def.node.init.elements : [];
};

/**
 * The entries a for-of binding walks: `for (const d of ["loops", …])` or of a
 * const array; nothing for any other binding.
 * @param {any} scope
 * @param {any} id
 * @returns {any[]}
 */
const forOfEntries = (scope, id) => {
  const def = findVariable(scope, id.name)?.defs[0];
  const loop = def?.type === "Variable" ? def.parent.parent : undefined;
  if (loop?.type !== "ForOfStatement" || loop.left !== def.parent) return [];
  return arrayEntries(scope, loop.right);
};

/** @param {any} callee */
const calleeName = (callee) =>
  callee.type === "Identifier"
    ? callee.name
    : callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier"
      ? callee.property.name
      : undefined;

/** @param {any} node */
const isChildProcessSource = (node) => node?.type === "Literal" && CHILD_PROCESS.has(node.value);

const runGroup = {
  meta: {
    type: "problem",
    docs: { description: "start a test's child processes through runGroup or spawnGroup" },
    messages: {
      runGroup: "start child processes through runGroup or spawnGroup (loops/test-temp.mjs)",
    },
    schema: [],
  },
  /** @param {any} context */
  create(context) {
    /** @param {any} node */
    const report = (node) => context.report({ node, messageId: "runGroup" });
    return {
      /** @param {any} node */
      ImportDeclaration(node) {
        if (isChildProcessSource(node.source)) report(node);
      },
      /** @param {any} node */
      ImportExpression(node) {
        if (isChildProcessSource(node.source)) report(node);
      },
      /** @param {any} node */
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          isChildProcessSource(node.arguments[0])
        )
          report(node);
      },
    };
  },
};

const fixtureCopy = {
  meta: {
    type: "problem",
    docs: { description: "copy loops/ and backlog/ in a test through the copy helpers" },
    messages: {
      fixtureCopy: "copy loops/ and backlog/ through copyLoops, copyLoopsFolders or copyBacklog",
    },
    schema: [],
  },
  /** @param {any} context */
  create(context) {
    return {
      /** @param {any} node */
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (!name || !COPY_CALLS.has(name)) return;
        const scope = context.sourceCode.getScope(node);
        /** @param {any} id */
        const bound = (id) => forOfEntries(scope, id);
        if (node.arguments.some((/** @type {any} */ arg) => holdsFixturePath(arg, bound)))
          context.report({ node, messageId: "fixtureCopy" });
      },
    };
  },
};

export const plugin = { rules: { "run-group": runGroup, "fixture-copy": fixtureCopy } };

/** @type {Record<"run-group" | "fixture-copy", string[]>} */
export const KNOWN_EXCEPTIONS = {
  "run-group": [
    "backlog/backlog-home.test.mjs",
    "backlog/backlog-move.test.mjs",
    "backlog/backlog-store.test.mjs",
    "backlog/backlog.test.mjs",
    "backlog/inbox-ingest.test.mjs",
    "backlog/inbox-move.test.mjs",
    "backlog/inbox-store-cli.test.mjs",
    "backlog/inbox-store-fetch-race.test.mjs",
    "backlog/inbox-store.test.mjs",
    "backlog/index-lock.test.mjs",
    "backlog/lock.test.mjs",
    "backlog/origin.test.mjs",
    "backlog/plan-copy.test.mjs",
    "backlog/plan-home.test.mjs",
    "backlog/plan-sync.test.mjs",
    "backlog/plans-move.test.mjs",
    "backlog/prefs-copy.test.mjs",
    "backlog/prefs-home.test.mjs",
    "backlog/registry.cli.test.mjs",
    "backlog/reopen.test.mjs",
    "backlog/set-topic-row.test.mjs",
    "backlog/signal-match.test.mjs",
    "backlog/unblock.test.mjs",
    "ci/blame.test.mjs",
    "ci/candidate.test.mjs",
    "ci/ci-ids.test.mjs",
    "ci/ci.test.mjs",
    "ci/prior-verdict.test.mjs",
    "ci/promote.test.mjs",
    "ci/release-gate.test.mjs",
    "ci/tier-data.test.mjs",
    "ci/workflow.test.mjs",
    "loops/account-headroom.test.mjs",
    "loops/account-links.test.mjs",
    "loops/account.test.mjs",
    "loops/anchors.test.mjs",
    "loops/arms-logic.test.mjs",
    "loops/arms-starts.test.mjs",
    "loops/ask-coordinator.test.mjs",
    "loops/ask-tender.test.mjs",
    "loops/ask.test.mjs",
    "loops/asks-import.test.mjs",
    "loops/asks-tidy-tick.test.mjs",
    "loops/asks.test.mjs",
    "loops/backlog-lock.test.mjs",
    "loops/branch-prefixes.test.mjs",
    "loops/browser-port.test.mjs",
    "loops/browser.test.mjs",
    "loops/bye.test.mjs",
    "loops/captain.test.mjs",
    "loops/card.test.mjs",
    "loops/check-budget.test.mjs",
    "loops/check-hook.test.mjs",
    "loops/check-plan-format.test.mjs",
    "loops/check-plan.test.mjs",
    "loops/check-run.test.mjs",
    "loops/codex-review.test.mjs",
    "loops/config-folder-sh.test.mjs",
    "loops/config-folder.test.mjs",
    "loops/config-rules.test.mjs",
    "loops/config.test.mjs",
    "loops/context.test.mjs",
    "loops/coordinator-prompt.test.mjs",
    "loops/coordinator-session.test.mjs",
    "loops/coordinator.test.mjs",
    "loops/cost-accounts.test.mjs",
    "loops/cost-items-churn.test.mjs",
    "loops/cost-items.test.mjs",
    "loops/cost-unpriced.test.mjs",
    "loops/cost.test.mjs",
    "loops/cross.test.mjs",
    "loops/dev-brought.test.mjs",
    "loops/dev-sync.test.mjs",
    "loops/disk.test.mjs",
    "loops/dispatch-code.test.mjs",
    "loops/dispatch-deaths.test.mjs",
    "loops/dispatch-drain.test.mjs",
    "loops/dispatch-headless.test.mjs",
    "loops/dispatch-jobs.test.mjs",
    "loops/dispatch-keep-alive.test.mjs",
    "loops/dispatch-lock.test.mjs",
    "loops/dispatch-place.test.mjs",
    "loops/dispatch-published.test.mjs",
    "loops/dispatch-requests.test.mjs",
    "loops/dispatch-restart.test.mjs",
    "loops/dispatch-superseded.test.mjs",
    "loops/dispatch-tender.test.mjs",
    "loops/dispatch-wake.test.mjs",
    "loops/dispatch-watcher.test.mjs",
    "loops/dispatch.test.mjs",
    "loops/dispatch/autostart-door.test.mjs",
    "loops/dispatch/autostart.test.mjs",
    "loops/dispatch/dispatch-context.test.mjs",
    "loops/dispatch/dispatch-stuck-tick.test.mjs",
    "loops/dispatch/job-watch-conditions.test.mjs",
    "loops/dispatch/job-watch-run.test.mjs",
    "loops/dispatch/job-watch-stop.test.mjs",
    "loops/dispatch/load-gate.test.mjs",
    "loops/dispatch/queue.test.mjs",
    "loops/dispatch/ready.test.mjs",
    "loops/dispatch/watchdog.test.mjs",
    "loops/doc.test.mjs",
    "loops/docs-headings.test.mjs",
    "loops/drain.test.mjs",
    "loops/escapes.test.mjs",
    "loops/exports.test.mjs",
    "loops/finish-cli.test.mjs",
    "loops/finish-tick.test.mjs",
    "loops/finish.test.mjs",
    "loops/fix-topics-prompt.test.mjs",
    "loops/flavor-prompts.test.mjs",
    "loops/flavor.test.mjs",
    "loops/fleet-asks.test.mjs",
    "loops/fleet-away.test.mjs",
    "loops/fleet-brief.test.mjs",
    "loops/fleet-budget.test.mjs",
    "loops/fleet-claims-live.test.mjs",
    "loops/fleet-claims.test.mjs",
    "loops/fleet-digest.test.mjs",
    "loops/fleet-drop.test.mjs",
    "loops/fleet-hard.test.mjs",
    "loops/fleet-machine.test.mjs",
    "loops/fleet-prompt.test.mjs",
    "loops/fleet-queue.test.mjs",
    "loops/fleet-records.test.mjs",
    "loops/fleet-reopen.test.mjs",
    "loops/fleet.test.mjs",
    "loops/format-check.test.mjs",
    "loops/headless-open.test.mjs",
    "loops/headless-push.test.mjs",
    "loops/headless-side.test.mjs",
    "loops/headless-slice.test.mjs",
    "loops/headless.test.mjs",
    "loops/home.test.mjs",
    "loops/hooks.test.mjs",
    "loops/host.test.mjs",
    "loops/hotfix-cmd.test.mjs",
    "loops/hub-answers.test.mjs",
    "loops/hub-digests.test.mjs",
    "loops/hub-machines.test.mjs",
    "loops/inbox-prompt.test.mjs",
    "loops/install-deps.test.mjs",
    "loops/install-steps.test.mjs",
    "loops/install.test.mjs",
    "loops/is-main.test.mjs",
    "loops/job-agent.test.mjs",
    "loops/job-then.test.mjs",
    "loops/job-tick.test.mjs",
    "loops/job.test.mjs",
    "loops/land-cross.test.mjs",
    "loops/land-effects.test.mjs",
    "loops/land-fence.test.mjs",
    "loops/land-force.test.mjs",
    "loops/land-gate-brake.test.mjs",
    "loops/land-gate.test.mjs",
    "loops/land-install-log.test.mjs",
    "loops/land-migrations.test.mjs",
    "loops/land-queue-hot.test.mjs",
    "loops/land-queue-land.test.mjs",
    "loops/land-rerun.test.mjs",
    "loops/land-resume.test.mjs",
    "loops/land-retry.test.mjs",
    "loops/land-services.test.mjs",
    "loops/land-store.test.mjs",
    "loops/land-to-test.test.mjs",
    "loops/land-unsynced-sync-instead.test.mjs",
    "loops/land-unsynced-sync.test.mjs",
    "loops/land-unsynced-worktree.test.mjs",
    "loops/land-unsynced.test.mjs",
    "loops/land.test.mjs",
    "loops/landed.test.mjs",
    "loops/landing/land-quarantine.test.mjs",
    "loops/landing/ship-ci-wait.test.mjs",
    "loops/lease-run.test.mjs",
    "loops/lease.test.mjs",
    "loops/lib.test.mjs",
    "loops/live-backend.test.mjs",
    "loops/ls.test.mjs",
    "loops/machine.test.mjs",
    "loops/message-outbox.test.mjs",
    "loops/message-pickup-hub.test.mjs",
    "loops/message-pickup-store.test.mjs",
    "loops/message-pickup.test.mjs",
    "loops/message.test.mjs",
    "loops/messages.test.mjs",
    "loops/metrics.test.mjs",
    "loops/new-slice-progress.test.mjs",
    "loops/new.test.mjs",
    "loops/notices.test.mjs",
    "loops/open-session-carry.test.mjs",
    "loops/open-session.test.mjs",
    "loops/peers.test.mjs",
    "loops/pin-target.test.mjs",
    "loops/plan-finish.test.mjs",
    "loops/plan-store-readers.test.mjs",
    "loops/planning-readers.test.mjs",
    "loops/platform.test.mjs",
    "loops/pr.test.mjs",
    "loops/prd-front.test.mjs",
    "loops/project-check.test.mjs",
    "loops/prompt-blocked-wait.test.mjs",
    "loops/prompt-golden.test.mjs",
    "loops/prompt-render.test.mjs",
    "loops/prompt-store.test.mjs",
    "loops/prompt-watches.test.mjs",
    "loops/prompt.test.mjs",
    "loops/ready.test.mjs",
    "loops/reclaim.test.mjs",
    "loops/recover-down-stuck.test.mjs",
    "loops/recover-down.test.mjs",
    "loops/recover-unattended.test.mjs",
    "loops/report.test.mjs",
    "loops/research.test.mjs",
    "loops/review.test.mjs",
    "loops/rm-cross.test.mjs",
    "loops/rm-ledger.test.mjs",
    "loops/rm-plan-format.test.mjs",
    "loops/rm-store.test.mjs",
    "loops/rotate-headless.test.mjs",
    "loops/rotate-into.test.mjs",
    "loops/rotate-self-sessions.test.mjs",
    "loops/rotate-self.test.mjs",
    "loops/rotate-slice-self.test.mjs",
    "loops/rotate-slices.test.mjs",
    "loops/rotate.test.mjs",
    "loops/run-log.test.mjs",
    "loops/second-repo.test.mjs",
    "loops/serve-cwd.test.mjs",
    "loops/serve-typegen-lock.test.mjs",
    "loops/service-backoff.test.mjs",
    "loops/service-cli.test.mjs",
    "loops/service-landed.test.mjs",
    "loops/service-serve.test.mjs",
    "loops/service-state.test.mjs",
    "loops/service.test.mjs",
    "loops/session-headless-resume.test.mjs",
    "loops/session-memory.test.mjs",
    "loops/session-names.test.mjs",
    "loops/session-requests.test.mjs",
    "loops/session.test.mjs",
    "loops/sessions.test.mjs",
    "loops/sessions/tend-inbox.test.mjs",
    "loops/setup-migrate.test.mjs",
    "loops/setup.test.mjs",
    "loops/shared-names.test.mjs",
    "loops/ship-record.test.mjs",
    "loops/ship-starter.test.mjs",
    "loops/ship.test.mjs",
    "loops/skeptics.test.mjs",
    "loops/slice-brief.test.mjs",
    "loops/slice-config-env.test.mjs",
    "loops/slice-fields.test.mjs",
    "loops/slice-hooks.test.mjs",
    "loops/slice-session.test.mjs",
    "loops/stack.test.mjs",
    "loops/start-targets.test.mjs",
    "loops/state-tender.test.mjs",
    "loops/status-extra.test.mjs",
    "loops/status-trim.test.mjs",
    "loops/store/checkpoint-due.test.mjs",
    "loops/store/db-clear.test.mjs",
    "loops/store/db-cutover-messages.test.mjs",
    "loops/store/db-cutover-records.test.mjs",
    "loops/store/db-cutover.test.mjs",
    "loops/sync-changelog.test.mjs",
    "loops/sync-plans-quiet.test.mjs",
    "loops/sync-plans-trunk-config.test.mjs",
    "loops/sync-plans.test.mjs",
    "loops/tag-proposal.test.mjs",
    "loops/tend.test.mjs",
    "loops/tender-prompt.test.mjs",
    "loops/tender-session.test.mjs",
    "loops/test-global-setup.test.mjs",
    "loops/test-limits.test.mjs",
    "loops/test-temp.test.mjs",
    "loops/tidy-asks.test.mjs",
    "loops/tidy-cli.test.mjs",
    "loops/tidy-jobs.test.mjs",
    "loops/tidy.test.mjs",
    "loops/token-price.test.mjs",
    "loops/tooling-lint.test.mjs",
    "loops/usage.test.mjs",
    "loops/watch-handback.test.mjs",
    "loops/watch-headless.test.mjs",
    "loops/watch.test.mjs",
    "loops/workers.test.mjs",
    "release/ship-changelog.test.mjs",
    "release/ship-install.test.mjs",
    "release/ship-queue.test.mjs",
    "release/ship-smoke.test.mjs",
    "release/ship.test.mjs",
  ],
  "fixture-copy": [
    "backlog/origin.test.mjs",
    "loops/backlog-lock.test.mjs",
    "loops/config-folder-sh.test.mjs",
    "loops/context-hook-link.test.mjs",
    "loops/coordinator-prompt.test.mjs",
    "loops/coordinator-session.test.mjs",
    "loops/dev-sync.test.mjs",
    "loops/dispatch/load-gate.test.mjs",
    "loops/dispatch/queue.test.mjs",
    "loops/drain.test.mjs",
    "loops/finish-cli.test.mjs",
    "loops/finish-tick.test.mjs",
    "loops/fix-topics-prompt.test.mjs",
    "loops/headless-open.test.mjs",
    "loops/headless-side.test.mjs",
    "loops/headless-slice.test.mjs",
    "loops/headless.test.mjs",
    "loops/home.test.mjs",
    "loops/install.test.mjs",
    "loops/job-agent.test.mjs",
    "loops/lander-start.test.mjs",
    "loops/ls.test.mjs",
    "loops/new-slice-progress.test.mjs",
    "loops/new.test.mjs",
    "loops/notices.test.mjs",
    "loops/peers.test.mjs",
    "loops/pin-target.test.mjs",
    "loops/prd-help.test.mjs",
    "loops/prompt-store.test.mjs",
    "loops/prompt.test.mjs",
    "loops/review.test.mjs",
    "loops/rm-ledger.test.mjs",
    "loops/route-golden.test.mjs",
    "loops/session-headless-resume.test.mjs",
    "loops/session-memory.test.mjs",
    "loops/session.test.mjs",
    "loops/slice-session.test.mjs",
    "loops/status-extra.test.mjs",
    "loops/tender-prompt.test.mjs",
    "loops/tender-session.test.mjs",
    "loops/tidy-cli.test.mjs",
    "loops/ts-hook.test.mjs",
  ],
};
