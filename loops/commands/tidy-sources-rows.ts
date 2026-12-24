// Tidy's facts about what is written down: the quarantine, ended jobs, and branches carrying planning files.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ciQuarantine } from "../testing/door.ts";
import { loadConfig } from "../config/config.ts";
import { isFinished } from "../../backlog/door.ts";
import { oldJobs } from "../jobs/door.ts";
import { ageOf } from "../shared/age.ts";
import { namedJobs } from "../dispatch/lander-store.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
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
