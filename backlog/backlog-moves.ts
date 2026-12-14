// The two moves to the inbox store (RISA-3903): `inbox to-repo` (inbox-move.mjs) and
// `to-store` (backlog-move.mjs, then plans-move.mjs). Loaded only for them. Every function
// takes the run (backlog-context.ts) first.
import { isAbsolute, relative } from "node:path";
import * as fmt from "./format.mjs";
import * as reg from "./registry.mjs";
import * as inboxMover from "./inbox-move.mjs";
import * as backlogMove from "./backlog-move.mjs";
import * as plansMove from "./plans-move.mjs";
import * as fleetClaims from "../loops/fleet/fleet-claims.mjs";
import { machineName } from "../loops/fleet/home.mjs";
import { pickup } from "./backlog-inbox.ts";
import { projectStore, read, withLock } from "./backlog-store-io.ts";
import type { BacklogRun } from "./backlog-context.ts";

/** The config's path in the main checkout; refused when it isn't in it. */
function configRelOf(run: BacklogRun): string {
  const configRel = relative(run.mainCheckout, run.configFile);
  if (configRel.startsWith("..") || isAbsolute(configRel))
    throw new fmt.BacklogError(
      `the config ${run.configFile} isn't in ${run.mainCheckout}: move it from there`,
    );
  return configRel;
}

/** `inbox to-repo <git url>`: the trunk inbox into a private store (backlog/inbox-move.mjs). */
export function inboxToRepo(run: BacklogRun, args: string[]): void {
  const [url, ...more] = args;
  if (url === undefined || more.length) throw new fmt.BacklogError("usage: inbox to-repo <git url>");
  const configRel = configRelOf(run);
  const lines = inboxMover.moveToRepo(url, {
    main: run.mainCheckout,
    gitDir: run.gitDir,
    name: run.NAME,
    remote: run.REMOTE,
    trunk: run.TRUNK,
    configRel,
    inboxRel: run.INBOX_REL,
    hasInbox: run.STORE !== null,
    by: run.who(),
    backlogFiles: run.BACKLOG_FILES,
    withLock: <T>(fn: () => T): T => withLock(run, fn),
  });
  for (const line of lines) console.log(line);
  pickup(run, "the inbox move");
}

/**
 * `to-store`: the trunk's backlog and archive into the inbox store (backlog/backlog-move.mjs),
 * then its plans (backlog/plans-move.mjs); with inbox.planning already set, the plans only.
 */
export function toStore(run: BacklogRun, args: string[]): void {
  const { mainCheckout, gitDir, REMOTE, TRUNK, PLANNING, STORE, config } = run;
  if (args.length) throw new fmt.BacklogError("usage: to-store");
  const configRel = configRelOf(run);
  const busyIn = busyNow(run);
  const plansOf = (to: { repo: string; folder: string } | null) => ({
    main: mainCheckout,
    gitDir,
    store: to,
    plansRel: config.paths.plans,
    prefsRel: config.paths.preferences ?? null,
    configRel,
    remote: REMOTE,
    trunk: TRUNK,
    busy: plansMove.busyTopics(busyIn),
    busyBranches: plansMove.busyBranches({ ...busyIn, machine: machineName() }),
    name: run.NAME,
    by: run.who(),
  });
  if (PLANNING) {
    for (const line of plansMove.movePlans(plansOf(PLANNING))) console.log(line);
    return pickup(run, "the plans move");
  }
  const to = STORE ? backlogMove.movedTo(STORE) : null;
  const plans = plansOf(to);
  // The refusals the plans move can see up front stop the backlog's move too.
  plansMove.checkPlans(plans);
  const lines = backlogMove.moveBacklog({
    main: mainCheckout,
    gitDir,
    store: STORE,
    planning: false,
    name: run.NAME,
    remote: REMOTE,
    trunk: TRUNK,
    configRel,
    backlogRel: run.REL,
    archiveRel: run.ARCHIVE_REL,
    by: run.who(),
    backlogFiles: run.BACKLOG_FILES,
    withLock: <T>(fn: () => T): T => withLock(run, fn),
  });
  for (const line of lines) console.log(line);
  let failed: Error | null = null;
  try {
    for (const line of plansMove.movePlans(plans)) console.log(line);
  } catch (e) {
    if (!(e instanceof fmt.BacklogError)) throw e;
    failed = e;
  }
  pickup(run, "the backlog move");
  if (failed)
    throw new fmt.BacklogError(
      `the backlog moved, the plans didn't: ${failed.message}; a rerun of to-store moves the plans`,
    );
}

/**
 * What tells the topics running or being planned (plans-move.mjs's busyTopics and
 * busyBranches): the main checkout's worktrees' branches, this project's fleet claims
 * in the store (after one fetch of it; a failed fetch reads the last fetched copy) and
 * the PRD rows.
 */
function busyNow(run: BacklogRun) {
  const worktreeBranches = [
    ...run.git(run.mainCheckout, "worktree", "list", "--porcelain").matchAll(/^branch (.+)$/gm),
  ].map((m) => m[1] as string);
  let claims: ReturnType<typeof fleetClaims.claimsNow> | null = null;
  if (run.STORE) {
    const s = projectStore(run);
    try {
      s.read(fleetClaims.CLAIMS_FILE);
    } catch (e) {
      if (!(run.store && e instanceof run.store.StoreError)) throw e;
      // unreachable: the last fetched copy, below
    }
    try {
      claims = fleetClaims.claimsNow({ store: s });
    } catch (e) {
      throw new fmt.BacklogError(
        `couldn't read the store's fleet claims (${e instanceof Error ? e.message : e}); nothing was written`,
      );
    }
  }
  const registry = reg.parseRegistry(read(run, { lenient: true }).preamble);
  return {
    worktreeBranches,
    prefixes: run.PREFIX,
    claims,
    project: run.NAME,
    rows: registry.format === "new" ? registry.rows : [],
  };
}
