// lint-rules.mjs: Risa's local ESLint plugin, three rules over test files
// (eslint.config.mjs turns them on for *.test.mjs).
//   risa/run-group: a test starts child processes through runGroup or
//     spawnGroup (loops/test-support/test-temp.mjs), so nothing outlives a killed test; an
//     import or require of node:child_process is flagged.
//   risa/fixture-copy: a test copies loops/ and backlog/ through copyLoops,
//     copyLoopsFolders or copyBacklog, never a list of its own; a copyFileSync,
//     cpSync or cp call whose arguments hold a "loops" or "backlog" path
//     literal (or a template literal piece naming one), a for-of variable over
//     an array holding one, or a const whose initialiser holds one (one level),
//     is flagged; so is a copy from a test's own folder (import.meta.dirname,
//     dirname(fileURLToPath(import.meta.url)), directly or through a const) when
//     the test sits in loops/ or backlog/ and the path doesn't climb out with ".."
//     or enter sample-project/ or fixture-project/ (test data, not code).
//   risa/fixed-timeout: a test's time limit scales with the machine's load
//     (scaledWait, BASE in loops/test-support/test-limits.mjs), never a fixed clock: a number
//     (or arithmetic of numbers only) as the timeout of it/test/describe (third
//     argument, or `timeout` in an options object, directly or through a
//     const) or a before*/after* hook
//     (second argument), or as testTimeout/hookTimeout in vi.setConfig, is
//     flagged (RISA-994, RISA-2883).
// KNOWN_EXCEPTIONS lists the test files that broke each rule when it landed;
// the config turns the rule off for them. The list only shrinks.

import { relative, sep } from "node:path";

const CHILD_PROCESS = new Set(["node:child_process", "child_process"]);
const COPY_CALLS = new Set(["copyFileSync", "cpSync", "cp"]);
const FIXTURE_FOLDER = /^(loops|backlog)\//;
const FIXTURE_SEGMENT = /(^|\/)(loops|backlog)(\/|$)/;

/** @param {unknown} value */
const isFixturePath = (value) =>
  typeof value === "string" &&
  (value === "loops" || value === "backlog" || value.startsWith("loops/") || value.startsWith("backlog/"));

/**
 * Whether a node, or any node under it, is a string literal naming loops/ or
 * backlog/ (a template literal with no expressions counts by its text; one with
 * expressions by any fixed piece holding a loops or backlog segment). An
 * identifier counts by what `bound` returns for it: the array entries a for-of
 * walks it through, or a const's initialiser.
 * @param {any} node
 * @param {(id: any) => any[]} bound
 * @returns {boolean}
 */
const holdsFixturePath = (node, bound) => {
  if (!node || typeof node.type !== "string") return false;
  if (node.type === "Literal") return isFixturePath(node.value);
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return isFixturePath(node.quasis[0]?.value.cooked);
  if (
    node.type === "TemplateLiteral" &&
    node.quasis.some((/** @type {any} */ q) => FIXTURE_SEGMENT.test(q.value.cooked ?? ""))
  )
    return true;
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
 * A const's initialiser, the one level a path held in a const is read through.
 * @param {any} scope
 * @param {any} id
 * @returns {any[]}
 */
const constInit = (scope, id) => {
  const def = findVariable(scope, id.name)?.defs[0];
  if (def?.type !== "Variable" || def.parent.kind !== "const" || def.node.id.type !== "Identifier") return [];
  return def.node.init ? [def.node.init] : [];
};

/** @param {any} node */
const isImportMeta = (node, /** @type {string} */ prop) =>
  node?.type === "MemberExpression" &&
  node.object.type === "MetaProperty" &&
  node.object.meta.name === "import" &&
  !node.computed &&
  node.property.name === prop;

/**
 * Whether an expression is the folder its module sits in: import.meta.dirname,
 * new URL(".", import.meta.url).pathname, or import.meta.url (through
 * fileURLToPath) under exactly one dirname.
 * @param {any} node
 * @param {number} ups the dirname calls already around it
 * @returns {boolean}
 */
const isOwnFolder = (node, ups = 0) => {
  if (isImportMeta(node, "dirname")) return ups === 0;
  if (isImportMeta(node, "url")) return ups === 1;
  if (
    ups === 0 &&
    node?.type === "MemberExpression" &&
    !node.computed &&
    node.property.name === "pathname" &&
    node.object.type === "NewExpression" &&
    node.object.callee.name === "URL" &&
    [".", "./"].includes(node.object.arguments[0]?.value) &&
    isImportMeta(node.object.arguments[1], "url")
  )
    return true;
  if (node?.type !== "CallExpression" || node.arguments.length !== 1) return false;
  const name = calleeName(node.callee);
  if (name === "dirname") return isOwnFolder(node.arguments[0], ups + 1);
  return name === "fileURLToPath" && isOwnFolder(node.arguments[0], ups);
};

/**
 * Whether a literal or template literal leaves the code the helpers copy: it
 * climbs out with "..", or enters a sample or fixture project (test data).
 * @param {any} node
 */
const leavesCode = (node) => {
  const text =
    node?.type === "Literal"
      ? node.value
      : node?.type === "TemplateLiteral"
        ? node.quasis[0]?.value.cooked
        : undefined;
  return typeof text === "string" && /^(\.\.|sample-project|fixture-project)(\/|$)/.test(text);
};

/**
 * Whether an identifier is a HERE imported from a module in the same folder
 * (dispatch-fixture.mjs's), read as that folder.
 * @param {any} scope
 * @param {any} id
 */
const isImportedHere = (scope, id) => {
  const def = findVariable(scope, id.name)?.defs[0];
  return (
    def?.type === "ImportBinding" &&
    def.node.type === "ImportSpecifier" &&
    def.node.imported.name === "HERE" &&
    /^\.\/[^/]+$/.test(def.parent.source.value)
  );
};

/**
 * Whether an argument is a path in the test's own folder: the folder itself
 * (directly, through a const or a HERE imported from beside it), or a
 * join/resolve from it that stays in its code.
 * @param {any} node
 * @param {any} scope
 * @returns {boolean}
 */
const inOwnFolder = (node, scope) => {
  /** @param {any} n */
  const folder = (n) =>
    isOwnFolder(n) ||
    (n?.type === "Identifier" &&
      (isImportedHere(scope, n) || constInit(scope, n).some((init) => isOwnFolder(init))));
  if (folder(node)) return true;
  if (node?.type !== "CallExpression") return false;
  const name = calleeName(node.callee);
  if (name !== "join" && name !== "resolve") return false;
  const [first, next] = node.arguments;
  return folder(first) && !leavesCode(next);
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
      runGroup: "start child processes through runGroup or spawnGroup (loops/test-support/test-temp.mjs)",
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
        const bound = (id) => [...forOfEntries(scope, id), ...constInit(scope, id)];
        const args = node.arguments;
        const inFixtureFolder = FIXTURE_FOLDER.test(
          relative(context.cwd, context.filename).split(sep).join("/"),
        );
        if (
          args.some((/** @type {any} */ arg) => holdsFixturePath(arg, bound)) ||
          (inFixtureFolder && args.some((/** @type {any} */ arg) => inOwnFolder(arg, scope)))
        )
          context.report({ node, messageId: "fixtureCopy" });
      },
    };
  },
};

const TEST_CALLS = new Set(["it", "test", "describe"]);
const HOOK_CALLS = new Set(["beforeAll", "beforeEach", "afterAll", "afterEach"]);
const CONFIG_LIMITS = new Set(["testTimeout", "hookTimeout"]);

/**
 * Whether an expression is a fixed number: a numeric literal, or arithmetic
 * over fixed numbers only (`2 * 60_000`). Anything naming a value (BASE, a
 * scaledWait call) is not.
 * @param {any} node
 * @returns {boolean}
 */
const isFixedNumber = (node) => {
  if (node?.type === "Literal") return typeof node.value === "number";
  if (node?.type === "UnaryExpression") return isFixedNumber(node.argument);
  if (node?.type === "BinaryExpression") return isFixedNumber(node.left) && isFixedNumber(node.right);
  return false;
};

/**
 * The identifier a test call is rooted at: `it` for it(…), it.skip(…),
 * it.each(table)(…) and it.concurrent.each(table)(…).
 * @param {any} callee
 * @returns {string | undefined}
 */
const rootName = (callee) => {
  let node = callee;
  while (node?.type === "MemberExpression" || node?.type === "CallExpression")
    node = node.type === "MemberExpression" ? node.object : node.callee;
  return node?.type === "Identifier" ? node.name : undefined;
};

/**
 * An object literal's non-computed properties named in NAMES.
 * @param {any} node
 * @param {Set<string>} names
 * @returns {any[]}
 */
const namedProps = (node, names) =>
  node?.type === "ObjectExpression"
    ? node.properties.filter(
        (/** @type {any} */ p) =>
          p.type === "Property" &&
          !p.computed &&
          names.has(p.key.type === "Identifier" ? p.key.name : p.key.value),
      )
    : [];

const fixedTimeout = {
  meta: {
    type: "problem",
    docs: { description: "scale a test's time limit with the load, never a fixed clock" },
    messages: {
      fixedTimeout:
        "a fixed time limit: scale it with scaledWait (loops/test-support/test-limits.mjs), from BASE",
    },
    schema: [],
  },
  /** @param {any} context */
  create(context) {
    /** @param {any} node */
    const check = (node) => {
      if (isFixedNumber(node)) context.report({ node, messageId: "fixedTimeout" });
    };
    const TIMEOUT = new Set(["timeout"]);
    return {
      /** @param {any} node */
      CallExpression(node) {
        const args = node.arguments;
        const callee = node.callee;
        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.object.type === "Identifier" &&
          callee.object.name === "vi" &&
          callee.property.name === "setConfig"
        ) {
          for (const p of namedProps(args[0], CONFIG_LIMITS)) check(p.value);
          return;
        }
        const name = rootName(callee);
        if (name && HOOK_CALLS.has(name)) check(args[1]);
        if (!name || !TEST_CALLS.has(name)) return;
        // it.each(table) itself, it.skipIf(cond): the table or condition, not a test.
        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          /^(each|for|skipIf|runIf)$/.test(callee.property.name)
        )
          return;
        check(args[2]);
        const scope = context.sourceCode.getScope(node);
        // An options object, as a literal or a const one level up (`const SLOW = { timeout: … }`).
        const options = args.flatMap((/** @type {any} */ arg) =>
          arg.type === "Identifier" ? constInit(scope, arg) : [arg],
        );
        for (const arg of options) for (const p of namedProps(arg, TIMEOUT)) check(p.value);
      },
    };
  },
};

export const plugin = {
  rules: { "run-group": runGroup, "fixture-copy": fixtureCopy, "fixed-timeout": fixedTimeout },
};

/** @type {Record<"run-group" | "fixture-copy" | "fixed-timeout", string[]>} */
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
    "backlog/inbox-store-notes.test.mjs",
    "backlog/inbox-store-write.test.mjs",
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
    "loops/commands/arms-logic.test.mjs",
    "loops/commands/arms-starts.test.mjs",
    "loops/ask-coordinator.test.mjs",
    "loops/ask-tender.test.mjs",
    "loops/ask.test.mjs",
    "loops/asks/asks-import.test.mjs",
    "loops/asks-tidy-tick.test.mjs",
    "loops/asks.test.mjs",
    "loops/backlog-lock.test.mjs",
    "loops/branch-prefixes.test.mjs",
    "loops/commands/browser-port.test.mjs",
    "loops/commands/browser.test.mjs",
    "loops/landing/codex-review.test.mjs",
    "loops/landing/sync-changelog.test.mjs",
    "loops/sessions/bye.test.mjs",
    "loops/sessions/captain.test.mjs",
    "loops/asks/card.test.mjs",
    "loops/check-budget.test.mjs",
    "loops/check-hook.test.mjs",
    "loops/check-plan-format.test.mjs",
    "loops/check-plan.test.mjs",
    "loops/check-run.test.mjs",
    "loops/config-folder-sh.test.mjs",
    "loops/config-folder.test.mjs",
    "loops/config-rules.test.mjs",
    "loops/config.test.mjs",
    "loops/sessions/context.test.mjs",
    "loops/coordinator-prompt.test.mjs",
    "loops/coordinator-session.test.mjs",
    "loops/sessions/coordinator.test.mjs",
    "loops/cost/cost-accounts.test.mjs",
    "loops/cost/cost-items-churn.test.mjs",
    "loops/cost/cost-items.test.mjs",
    "loops/cost/cost-unpriced.test.mjs",
    "loops/cost/cost.test.mjs",
    "loops/landing/cross.test.mjs",
    "loops/landing/dev-brought.test.mjs",
    "loops/dev-sync.test.mjs",
    "loops/disk.test.mjs",
    "loops/dispatch/autostart.test.mjs",
    "loops/dispatch/dispatch-code.test.mjs",
    "loops/dispatch/dispatch-context.test.mjs",
    "loops/dispatch/dispatch-deaths.test.mjs",
    "loops/dispatch/dispatch-drain.test.mjs",
    "loops/dispatch/dispatch-headless.test.mjs",
    "loops/dispatch/dispatch-jobs.test.mjs",
    "loops/dispatch/dispatch-keep-alive.test.mjs",
    "loops/dispatch/dispatch-lock.test.mjs",
    "loops/dispatch/dispatch-place.test.mjs",
    "loops/dispatch/dispatch-published.test.mjs",
    "loops/dispatch/dispatch-requests.test.mjs",
    "loops/dispatch/dispatch-restart.test.mjs",
    "loops/dispatch/dispatch-stuck-tick.test.mjs",
    "loops/dispatch/dispatch-superseded.test.mjs",
    "loops/dispatch/dispatch-tender.test.mjs",
    "loops/dispatch/dispatch-wake.test.mjs",
    "loops/dispatch/dispatch-watcher.test.mjs",
    "loops/dispatch/dispatch.test.mjs",
    "loops/dispatch/job-watch-conditions.test.mjs",
    "loops/dispatch/job-watch-run.test.mjs",
    "loops/dispatch/job-watch-stop.test.mjs",
    "loops/dispatch/load-gate.test.mjs",
    "loops/dispatch/queue.test.mjs",
    "loops/dispatch/ready.test.mjs",
    "loops/dispatch/watchdog.test.mjs",
    "loops/doc.test.mjs",
    "loops/docs-headings.test.mjs",
    "loops/dispatch/drain-core.test.mjs",
    "loops/escapes.test.mjs",
    "loops/exports.test.mjs",
    "loops/landing/finish-cli.test.mjs",
    "loops/landing/finish-tick.test.mjs",
    "loops/landing/finish.test.mjs",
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
    "loops/sessions/headless.test.mjs",
    "loops/home.test.mjs",
    "loops/hooks.test.mjs",
    "loops/host.test.mjs",
    "loops/hotfix-cmd.test.mjs",
    "loops/store/hub-answers.test.mjs",
    "loops/store/hub-digests.test.mjs",
    "loops/store/hub-machines.test.mjs",
    "loops/inbox-prompt.test.mjs",
    "loops/landing/install-deps.test.mjs",
    "loops/landing/install-steps.test.mjs",
    "loops/landing/install.test.mjs",
    "loops/shared/is-main.test.mjs",
    "loops/dispatch/job-agent.test.mjs",
    "loops/dispatch/job-then.test.mjs",
    "loops/dispatch/job-tick.test.mjs",
    "loops/dispatch/job.test.mjs",
    "loops/land-cross.test.mjs",
    "loops/land-effects.test.mjs",
    "loops/land-force.test.mjs",
    "loops/land-gate-brake.test.mjs",
    "loops/land-gate.test.mjs",
    "loops/land-install-log.test.mjs",
    "loops/landing/land-migrations.test.mjs",
    "loops/land-queue-hot.test.mjs",
    "loops/land-queue-land.test.mjs",
    "loops/land-rerun.test.mjs",
    "loops/land-resume.test.mjs",
    "loops/landing/land-retry.test.mjs",
    "loops/land-services.test.mjs",
    "loops/land-store.test.mjs",
    "loops/land-to-test.test.mjs",
    "loops/land-unsynced-sync-instead.test.mjs",
    "loops/land-unsynced-sync.test.mjs",
    "loops/land-unsynced-worktree.test.mjs",
    "loops/land-unsynced.test.mjs",
    "loops/landing/land.test.mjs",
    "loops/landing/land-fence.test.mjs",
    "loops/landing/land-quarantine.test.mjs",
    "loops/landing/landed.test.mjs",
    "loops/landing/ship-ci-wait.test.mjs",
    "loops/lease-run.test.mjs",
    "loops/lease.test.mjs",
    "loops/lib.test.mjs",
    "loops/store/live-backend.test.mjs",
    "loops/commands/ls.test.mjs",
    "loops/machine.test.mjs",
    "loops/message-outbox.test.mjs",
    "loops/message-pickup-hub.test.mjs",
    "loops/message-pickup-store.test.mjs",
    "loops/message-pickup.test.mjs",
    "loops/message.test.mjs",
    "loops/messages.test.mjs",
    "loops/metrics.test.mjs",
    "loops/commands/new-slice-progress.test.mjs",
    "loops/commands/new.test.mjs",
    "loops/notices.test.mjs",
    "loops/open-session-carry.test.mjs",
    "loops/sessions/open-session.test.mjs",
    "loops/peers.test.mjs",
    "loops/landing/pin-target.test.mjs",
    "loops/landing/plan-finish.test.mjs",
    "loops/plan-store-readers.test.mjs",
    "loops/planning-readers.test.mjs",
    "loops/platform.test.mjs",
    "loops/landing/pr.test.mjs",
    "loops/prd-front.test.mjs",
    "loops/project-check.test.mjs",
    "loops/prompt-blocked-wait.test.mjs",
    "loops/prompts/prompt-render.test.mjs",
    "loops/prompt-store.test.mjs",
    "loops/prompt-watches.test.mjs",
    "loops/prompt.test.mjs",
    "loops/landing/ready.test.mjs",
    "loops/commands/reclaim.test.mjs",
    "loops/commands/recover-down-stuck.test.mjs",
    "loops/commands/recover-down.test.mjs",
    "loops/commands/recover-unattended.test.mjs",
    "loops/report.test.mjs",
    "loops/landing/review.test.mjs",
    "loops/commands/rm-cross.test.mjs",
    "loops/commands/rm-ledger.test.mjs",
    "loops/commands/rm-plan-format.test.mjs",
    "loops/commands/rm-store.test.mjs",
    "loops/rotate-headless.test.mjs",
    "loops/sessions/rotate-into.test.mjs",
    "loops/rotate-self-sessions.test.mjs",
    "loops/rotate-self.test.mjs",
    "loops/rotate-slice-self.test.mjs",
    "loops/rotate-slices.test.mjs",
    "loops/landing/run-log.test.mjs",
    "loops/second-repo.test.mjs",
    "loops/serve-cwd.test.mjs",
    "loops/serve-typegen-lock.test.mjs",
    "loops/config/service-backoff.test.mjs",
    "loops/config/service-cli.test.mjs",
    "loops/config/service-landed.test.mjs",
    "loops/config/service-serve.test.mjs",
    "loops/config/service-state.test.mjs",
    "loops/config/service.test.mjs",
    "loops/session-headless-resume.test.mjs",
    "loops/session-memory.test.mjs",
    "loops/sessions/session-names.test.mjs",
    "loops/sessions/session.test.mjs",
    "loops/sessions/sessions.test.mjs",
    "loops/sessions/research.test.mjs",
    "loops/sessions/rotate.test.mjs",
    "loops/sessions/session-requests.test.mjs",
    "loops/sessions/tend-inbox.test.mjs",
    "loops/sessions/tend.test.mjs",
    "loops/config/setup-migrate.test.mjs",
    "loops/config/setup.test.mjs",
    "loops/shared-names.test.mjs",
    "loops/landing/ship-record.test.mjs",
    "loops/landing/ship-starter.test.mjs",
    "loops/landing/ship.test.mjs",
    "loops/skeptics.test.mjs",
    "loops/prompts/slice-brief.test.mjs",
    "loops/slice-config-env.test.mjs",
    "loops/slice-fields.test.mjs",
    "loops/sessions/slice-hooks.test.mjs",
    "loops/sessions/slice-session.test.mjs",
    "loops/commands/stack.test.mjs",
    "loops/start-targets.test.mjs",
    "loops/fleet/state-tender.test.mjs",
    "loops/commands/status-extra.test.mjs",
    "loops/store/checkpoint-due.test.mjs",
    "loops/store/db-clear.test.mjs",
    "loops/store/db-cutover-messages.test.mjs",
    "loops/store/db-cutover-records.test.mjs",
    "loops/store/db-cutover.test.mjs",
    "loops/store/status-trim.test.mjs",
    "loops/sync-plans-quiet.test.mjs",
    "loops/sync-plans-trunk-config.test.mjs",
    "loops/sync-plans.test.mjs",
    "loops/landing/tag-proposal.test.mjs",
    "loops/tender-prompt.test.mjs",
    "loops/tender-session.test.mjs",
    "loops/test-support/test-global-setup.test.mjs",
    "loops/test-support/test-limits.test.mjs",
    "loops/test-support/test-temp.test.mjs",
    "loops/commands/tidy-asks.test.mjs",
    "loops/commands/tidy-cli.test.mjs",
    "loops/commands/tidy-jobs.test.mjs",
    "loops/commands/tidy.test.mjs",
    "loops/cost/token-price.test.mjs",
    "loops/tooling-lint.test.mjs",
    "loops/usage.test.mjs",
    "loops/watch-handback.test.mjs",
    "loops/watch-headless.test.mjs",
    "loops/sessions/watch.test.mjs",
    "loops/commands/workers.test.mjs",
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
    "loops/dispatch/dispatch-headless.test.mjs",
    "loops/dispatch/dispatch-requests.test.mjs",
    "loops/dispatch/lander-dispatch.test.mjs",
    "loops/dispatch/lander-start.test.mjs",
    "loops/dispatch/load-gate.test.mjs",
    "loops/dispatch/queue.test.mjs",
    "loops/dispatch/drain-core.test.mjs",
    "loops/exports.test.mjs",
    "loops/landing/finish-cli.test.mjs",
    "loops/landing/finish-tick.test.mjs",
    "loops/fix-topics-prompt.test.mjs",
    "loops/headless-open.test.mjs",
    "loops/headless-side.test.mjs",
    "loops/headless-slice.test.mjs",
    "loops/sessions/headless.test.mjs",
    "loops/home.test.mjs",
    "loops/landing/install.test.mjs",
    "loops/dispatch/job-agent.test.mjs",
    "loops/commands/ls.test.mjs",
    "loops/commands/new-slice-progress.test.mjs",
    "loops/commands/new.test.mjs",
    "loops/notices.test.mjs",
    "loops/peers.test.mjs",
    "loops/landing/pin-target.test.mjs",
    "loops/commands/prd-help.test.mjs",
    "loops/prompt-store.test.mjs",
    "loops/prompt.test.mjs",
    "loops/landing/review.test.mjs",
    "loops/commands/rm-ledger.test.mjs",
    "loops/rotate-headless.test.mjs",
    "loops/rotate-slice-self.test.mjs",
    "loops/second-repo.test.mjs",
    "loops/session-headless-resume.test.mjs",
    "loops/session-memory.test.mjs",
    "loops/sessions/session.test.mjs",
    "loops/sessions/sessions.test.mjs",
    "loops/sessions/slice-session.test.mjs",
    "loops/commands/status-extra.test.mjs",
    "loops/tender-prompt.test.mjs",
    "loops/tender-session.test.mjs",
    "loops/commands/tidy-cli.test.mjs",
    "loops/commands/ts-hook.test.mjs",
  ],
  "fixed-timeout": [
    "backlog/backlog-frozen.test.mjs",
    "backlog/backlog-hub.test.mjs",
    "backlog/backlog-to-hub.test.mjs",
    "loops/commands/arms-check.test.mjs",
    "loops/commands/arms-checkout.test.mjs",
    "loops/commands/arms-hotfix.test.mjs",
    "loops/commands/arms-logic.test.mjs",
    "loops/commands/arms-parity.test.mjs",
    "loops/commands/arms-plan.test.mjs",
    "loops/commands/arms-starts.test.mjs",
    "loops/commands/arms-sync.test.mjs",
    "loops/commands/arms-watch.test.mjs",
    "loops/ask-queue.test.mjs",
    "loops/asks-clear.test.mjs",
    "loops/asks-hub.test.mjs",
    "loops/asks/asks-import.test.mjs",
    "loops/asks/asks-listen.test.mjs",
    "loops/asks-move-tick.test.mjs",
    "loops/asks-queue.test.mjs",
    "loops/prompts/backlog-report-prompt.test.mjs",
    "loops/commands/browser-port.test.mjs",
    "loops/commands/browser.test.mjs",
    "loops/check-tooling.test.mjs",
    "loops/commands/cli.test.mjs",
    "loops/sessions/coordinator.test.mjs",
    "loops/cost/cost-import.test.mjs",
    "loops/cost/cost-items-churn.test.mjs",
    "loops/cost/cost-unpriced.test.mjs",
    "loops/cost/cost.test.mjs",
    "loops/cost/hub-cost.test.mjs",
    "loops/disk.test.mjs",
    "loops/dispatch/dispatch-backlog-outage.test.mjs",
    "loops/dispatch/dispatch-hold.test.mjs",
    "loops/dispatch/dispatch-outage-check.test.mjs",
    "loops/dispatch/dispatch-outage.test.mjs",
    "loops/dispatch/dispatch-restart.test.mjs",
    "loops/dispatch/lander-dispatch.test.mjs",
    "loops/dispatch/lander-land.test.mjs",
    "loops/dispatch/lander-measure.test.mjs",
    "loops/dispatch/lander-plan.test.mjs",
    "loops/dispatch/lander-review.test.mjs",
    "loops/dispatch/lander-run.test.mjs",
    "loops/dispatch/lander-start.test.mjs",
    "loops/dispatch/lander-wake.test.mjs",
    "loops/dispatch/queue.test.mjs",
    "loops/fleet-drop.test.mjs",
    "loops/fleet-outage-start.test.mjs",
    "loops/commands/help-every.test.mjs",
    "loops/commands/help-named.test.mjs",
    "loops/commands/help-subcommands.test.mjs",
    "loops/home.test.mjs",
    "loops/store/hub-answers.test.mjs",
    "loops/store/hub-asks.test.mjs",
    "loops/store/hub-backlog.test.mjs",
    "loops/store/hub-digests.test.mjs",
    "loops/store/hub-machines.test.mjs",
    "loops/dispatch/job.test.mjs",
    "loops/landing/land-fence.test.mjs",
    "loops/landing/land-retry.test.mjs",
    "loops/landing/pin-bump.test.mjs",
    "loops/lease-run.test.mjs",
    "loops/lease.test.mjs",
    "loops/commands/ls.test.mjs",
    "loops/message-outbox.test.mjs",
    "loops/message-pickup-hub.test.mjs",
    "loops/message-pickup-store.test.mjs",
    "loops/message.test.mjs",
    "loops/sessions/open-session.test.mjs",
    "loops/prd-front.test.mjs",
    "loops/prompts/prompt-render.test.mjs",
    "loops/commands/rm-ledger.test.mjs",
    "loops/sessions/session-watch.test.mjs",
    "loops/landing/ship.test.mjs",
    "loops/commands/status-extra.test.mjs",
    "loops/store/db-drill.test.mjs",
    "loops/store/db-rotate.test.mjs",
    "loops/test-support/test-temp.test.mjs",
    "loops/commands/tidy-asks.test.mjs",
    "release/ship-install.test.mjs",
    "release/ship-smoke.test.mjs",
  ],
};
