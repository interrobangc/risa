// The one-time moves' joins (RISA-4799), for `risa backlog`: `to-store`, which moves the backlog
// and then its plans, and what `to-hub` asks of other areas, the releases the machines run. Each
// is kept until every project is on the hub. Loaded only for them.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { inboxStore, planningStore } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { digestsNow } from "../fleet/fleet-budget.ts";
import { CLAIMS_FILE, claimsNow } from "../fleet/fleet-claims.ts";
import { MACHINE_SUFFIX } from "../fleet/fleet-machine.ts";
import { runningRelease } from "../landing/pin.ts";
import { PlanError } from "../planning/plan-copy.ts";
import { busyBranches, busyTopics, checkPlans, movePlans } from "../planning/plans-move.ts";
import { listRecords } from "../store/hub-records.ts";
import { StoreError } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import type { Releases, WordRun } from "../../backlog/door.ts";

const GIT_TIMEOUT_MS = 120_000;
/** The tool's folder: an installed release's, or a checkout. */
const TOOL_ROOT = join(import.meta.dirname, "../..");

/**
 * The store's fleet claims, after one fetch of it (a failed fetch reads the last fetched copy);
 * null with no store.
 */
function claimsOf(config: WordRun["config"]): ReturnType<typeof claimsNow> | null {
  const at = inboxStore(config);
  if (!at) return null;
  const store = storeFor(at.repo);
  try {
    store.read(CLAIMS_FILE);
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    // unreachable: the last fetched copy, below
  }
  try {
    return claimsNow({ store });
  } catch (e) {
    throw new PlanError(
      `couldn't read the store's fleet claims (${e instanceof Error ? e.message : e}); nothing was written`,
    );
  }
}

/** The branches of MAIN's worktrees. */
const worktreeBranches = (main: string): string[] =>
  [
    ...execFileSync("git", ["-C", main, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    }).matchAll(/^branch (.+)$/gm),
  ].map((m) => m[1] as string);

/**
 * `to-store`: the trunk's backlog and archive into the private store (the backlog's own move),
 * then its plans (planning/plans-move.ts), but those of a topic running or being planned; with
 * inbox.planning already set, the plans only, which also finishes a move stopped between the two.
 */
export async function toStore(w: WordRun): Promise<void> {
  const { config, main } = w;
  if (w.pos.length) throw new PlanError("usage: to-store");
  const own = await w.storeMove();
  const busy = {
    worktreeBranches: worktreeBranches(main),
    prefixes: config.branches.prefixes,
    claims: claimsOf(config),
    project: config.name,
    rows: own.topics(),
  };
  const plans = {
    main,
    gitDir: own.gitDir,
    store: own.to,
    plansRel: config.paths.plans,
    prefsRel: config.paths.preferences ?? null,
    configRel: own.configRel,
    remote: own.remote,
    trunk: own.trunk,
    busy: busyTopics(busy),
    busyBranches: busyBranches({ ...busy, machine: machineName() }),
    name: config.name,
    by: own.by,
    message: own.message,
  };
  const print = (lines: string[]) => {
    for (const line of lines) console.log(line);
  };
  if (own.done) {
    print(movePlans(plans));
    return own.pickup("the plans move");
  }
  // The refusals the plans move can see up front stop the backlog's move too.
  checkPlans(plans);
  print(own.move());
  let failed: PlanError | null = null;
  try {
    print(movePlans(plans));
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    failed = e;
  }
  own.pickup("the backlog move");
  if (failed)
    throw new PlanError(
      `the backlog moved, the plans didn't: ${failed.message}; a rerun of to-store moves the plans`,
    );
}

/** What `to-hub` asks: this command's release, the projects' digests, and the machines the hub knows. */
export function releases(config: WordRun["config"]): Releases {
  const { env } = process;
  const store = () => storeFor((planningStore(config) as { repo: string }).repo, { env });
  return {
    running: () => runningRelease(TOOL_ROOT, env.HOME || homedir()),
    digests: () => digestsNow({ store: store(), env }),
    // Their machine records; the store's files while those live in git.
    machines: () => {
      const at = store();
      const listed = listRecords({ store: at, markerKind: "machines", kind: "machine", env });
      if ("rows" in listed) return listed.rows.map((r) => r.key);
      return at
        .names({ fetch: false })
        .filter((n) => n.endsWith(MACHINE_SUFFIX))
        .map((n) => n.slice(0, -MACHINE_SUFFIX.length));
    },
  };
}
