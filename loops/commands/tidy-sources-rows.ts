// Tidy's facts about what is written down: the quarantine, ended jobs, and branches carrying planning files.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ciQuarantine } from "../testing/door.ts";
import { landedTopics, landedWithCode } from "../landing/door.ts";
import { branchKinds, loadConfig, planningStore } from "../config/config.ts";
import { isFinished } from "../../backlog/door.ts";
import { oldJobs } from "../jobs/door.ts";
import { ageOf } from "../shared/age.ts";
import { namedJobs } from "../build/door.ts";
import { clearableAsks } from "../attention/asks-import.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { asksDirOf } from "../attention/door.ts";
import { run, git, lines } from "./tidy-read.ts";

const { quarantineLines } = await ciQuarantine();

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The quarantine entries on dev whose item is finished or archived. Anything
 * unreadable lists nothing, so tidy never removes an entry on a guess.
 */
export function collectQuarantineDone(
  main: string,
  items: { id: string; status: string }[] | null | undefined = undefined,
) {
  const list = loadConfig().config.paths.quarantine;
  if (!list) return [];
  const text = git(main, ["show", `HEAD:${list}`]);
  // The caller's `list --all --json`, when it has one: the backlog read once a list (RISA-4038).
  const all = (() => {
    if (items !== undefined) return items;
    const listed = run(
      process.execPath,
      [...TS_HOOK_ARGS, join(HERE, "backlog-front.ts"), "list", "--all", "--json"],
      {
        cwd: main,
        timeout: 15_000,
      },
    );
    try {
      return listed.ok ? (JSON.parse(listed.out) as { id: string; status: string }[]) : null;
    } catch {
      // fallback: an unreadable list removes no entry, as a failed one doesn't
      return null;
    }
  })();
  if (!text.ok || !all) return [];
  try {
    // `list --all` includes archived items, each with its worked-out status.
    const finished = new Set(
      all.filter((i: { status: string }) => isFinished(i)).map((i: { id: string }) => i.id),
    );
    // The list's lenient reader, which filing's prune and land's drop share.
    return quarantineLines(text.out)
      .filter((entry) => finished.has(entry.item))
      .map(({ file, name, item }) => ({ file, name, item }));
  } catch {
    // fallback: an unreadable list removes no entry
    return [];
  }
}

/**
 * The ended jobs past their state's keep in the jobs dir, each with its files, less those a
 * lander names (jobs/prune.ts oldJobs, which each job tick also prunes).
 */
export function collectOldJobs(main: string, env: Record<string, string | undefined>, now: number) {
  return oldJobs({ env, main }, { keep: namedJobs({ env, cwd: main }), now }).map((j) => ({
    id: j.id,
    state: j.state,
    age: ageOf(j.ageMs),
    paths: j.paths,
  }));
}

/**
 * The branches whose tip's tree still carries planning files under PLANS, the config's paths.plans (RISA-1236):
 * each local branch and each origin/ remote-tracking branch, never TRUNK, a branch in
 * KEPT, origin/HEAD or a ci/ ref. The files there tracked on TRUNK's tip (or
 * origin/TRUNK's, without a local one) are kept by design and don't count. Under
 * `inbox.planning` the planning files live in the store: a branch made before the move
 * still has them, and pushing it leaks them.
 */
export function collectPlanningLeaks(
  main: string,
  trunk: string,
  kept: string[] = [],
  plans = "plans",
): { ref: string; remote: boolean; files: string[] }[] {
  const trunkRef = git(main, ["rev-parse", "--verify", "--quiet", trunk]).ok ? trunk : `origin/${trunk}`;
  const skip = (name: string) =>
    name === trunk || kept.includes(name) || name === "HEAD" || name.startsWith("ci/");
  const refs = [
    ...lines(git(main, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).out)
      .filter((b) => !skip(b))
      .map((ref) => ({ ref, remote: false })),
    ...lines(git(main, ["for-each-ref", "--format=%(refname)", "refs/remotes/origin"]).out)
      .map((r) => r.slice("refs/remotes/".length))
      .filter((r) => !skip(r.slice("origin/".length)))
      .map((ref) => ({ ref, remote: true })),
  ];
  const plansOf = plansReader(main, [trunkRef, ...refs.map((r) => r.ref)], plans);
  const byDesign = new Set(plansOf(trunkRef));
  return refs.flatMap(({ ref, remote }) => {
    const files = plansOf(ref).filter((f) => !byDesign.has(f));
    return files.length ? [{ ref, remote, files }] : [];
  });
}

/**
 * The files under PLANS of each of REFS, as `git ls-tree -r --name-only <ref> -- <plans>/` lists
 * them, from one `cat-file` naming each ref's tree there and one ls-tree per distinct tree
 * (RISA-4038: a ls-tree a branch, ~160 on a busy checkout). When that cat-file fails, each
 * ref is listed alone.
 */
function plansReader(main: string, refs: string[], plans: string) {
  const alone = (ref: string) =>
    lines(git(main, ["ls-tree", "-r", "--name-only", ref, "--", `${plans}/`]).out);
  const r = spawnSync(
    "git",
    ["--no-optional-locks", "-C", main, "cat-file", "--batch-check=%(objectname) %(objecttype)"],
    {
      input: refs.map((ref) => `${ref}:${plans}\n`).join(""),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const rows = (r.stdout ?? "").split("\n").slice(0, refs.length);
  if (r.status !== 0 || rows.length !== refs.length) return alone;
  const treeOf = new Map(
    refs.map((ref, i) => {
      const [oid, type] = rows[i].split(" ");
      return [ref, type === "tree" ? oid : null];
    }),
  );
  const files: Map<string, string[]> = new Map();
  return (ref: string) => {
    if (!treeOf.has(ref)) return alone(ref);
    const tree = treeOf.get(ref);
    if (!tree) return [];
    if (!files.has(tree))
      files.set(
        tree,
        lines(git(main, ["ls-tree", "-r", "--name-only", tree]).out).map((f) => `${plans}/${f}`),
      );
    return files.get(tree) as string[];
  };
}

/** The registry's rows as `prd list --json` gives them. */
type Row = { topic: string; flags: string[]; state: string; waiting: number; notes?: string };

/** The backlog's items, archived ones among them, and the registry's rows; each null when unread. */
export function backlogRows(main: string, env: NodeJS.ProcessEnv) {
  const backlog = join(HERE, "backlog-front.ts");
  const json = (args: string[]) => {
    if (!existsSync(backlog)) return null;
    const r = run(process.execPath, [...TS_HOOK_ARGS, backlog, ...args], { cwd: main, env });
    try {
      return r.ok ? JSON.parse(r.out) : null;
    } catch {
      // fallback: an unread backlog lists nothing to remove
      return null;
    }
  };

  const allItems = json(["list", "--all", "--json"]);
  const registry: Row[] | null = json(["prd", "list", "--json"]);
  return { allItems, registry };
}

/** The landed topics among all the registry or a prd/ worktree names, each with what is left of it. */
export function landedLeft(
  main: string,
  env: NodeJS.ProcessEnv,
  {
    registry,
    worktrees,
    prdWorktrees,
  }: {
    registry: Row[] | null;
    worktrees: { name: string; branch: string }[];
    prdWorktrees: string[] | null;
  },
) {
  const kinds = branchKinds();
  const prdWorktree = (topic: string) =>
    worktrees.find((w) => w.branch === kinds.branch("prd", topic))?.name ?? null;
  const topics = [...new Set([...(registry ?? []).map((r) => r.topic), ...(prdWorktrees ?? [])])];
  // The configured trunk, as dispatch/finish-facts.ts reads it.
  const landTrunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(main, topics, landTrunk, { rows: registry });
  const code = landedWithCode(
    main,
    topics.filter((t) => !plain[t]),
    landTrunk,
  );
  return (
    topics
      // One whose plan can't be read isn't known to be done.
      .filter((t) => (plain[t] && !plain[t].planUnread) || code[t])
      .map((topic) => {
        const row = registry?.find((r) => r.topic === topic);
        return {
          topic,
          code: !plain[topic],
          standing: !!row?.flags.includes("standing"),
          worktree: prdWorktree(topic),
          rowDone: row ? row.flags.includes("done") : null,
        };
      })
  );
}

/** A moved asks folder's sent files; an unreadable folder or mark gives none. */
export function sentAskFiles(main: string, env: NodeJS.ProcessEnv, now: number) {
  const asksDir = asksDirOf(main, env);
  let sentAsks: { dir: string; go: string[]; kept: string[]; age: string } | undefined;
  try {
    const { at, go, kept } = clearableAsks(asksDir, { now });
    if (at) sentAsks = { dir: asksDir, go, kept, age: ageOf(now - Date.parse(at)) };
  } catch {
    // fallback: an unreadable folder or mark gives no file to delete
    sentAsks = undefined;
  }
  return sentAsks;
}

/** Whether planning files belong in the store, and then the branches still carrying them. */
export function planningFacts(main: string, env: NodeJS.ProcessEnv) {
  const { config } = loadConfig();
  const planning = !!planningStore(config);
  const planningLeaks = planning
    ? collectPlanningLeaks(main, env.TRUNK || branchKinds().trunk, branchKinds().kept, config.paths.plans)
    : [];
  return { planning, planningLeaks };
}
