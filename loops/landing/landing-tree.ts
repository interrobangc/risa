// The worktree a landing of `risa check-and-land` works in, its own: `.loops/.land-<the builder's folder>`,
// on the local branch `landing/<branch>`, which starts at the commit the landing was started on. This module
// alone makes and removes one (PAGE.md, _A landing, start to end_).
//
//   openTree    takes the tree (one landing of a builder's worktree at a time), clears what a killed one left,
//               makes it at the commit and installs the project's packages there
//   closeTree   gives the builder's branch what the landing added (handBack), then removes the tree
//   landingLive whether a landing of a builder's worktree runs
//   dropLeftover what a killed landing left, removed with the builder's worktree (`risa rm`)
//
// `risa pr`, `review` and `land` are told of the tree by LANDING_TREE (landing-ref.ts), which goes no
// further: a project's own command may start a landing of its own (this repo's tests do).
//
// Who holds a tree is in `.loops/.landing-trees/`: the owner's file `<folder>.<pid>`, and an empty mark for
// each process group the attempt started, `<folder>~group.<pid>`, or `<folder>~land.<pid>` for its `land`
// (no branch's name has a `~`). A group outlives a KILL of its owner: the next landing ends a check's
// before it removes the tree under it, and is refused while a `land` still runs, which is never killed.
import { mkdirSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import type { loadConfig } from "../config/config.ts";
import { hasHook, runHook } from "../config/hooks.ts";
import { fsNow, withLock } from "../shared/lock.ts";
import { nameWriter, processProbe, writerOf } from "../shared/processes.ts";
import { endGroups, groupAlive } from "../shared/run-group.ts";
import type { Groups } from "./check-groups.ts";
import { gitIn } from "./phase-run.ts";
import { LANDED_TRAILER, landingRef, treeName } from "./landing-ref.ts";
import { lib } from "./shell-lib.ts";

type Env = NodeJS.ProcessEnv;
type Config = ReturnType<typeof loadConfig>["config"];

/** A check's group left by a killed landing: from its TERM to its KILL. */
const GRACE_MS = 5000;

/** The landing's worktree for the builder's worktree HOME. */
export const treeOf = (main: string, home: string): string => join(main, ".loops", treeName(basename(home)));

/** The copy of the commit a code review reads while `hooks.landCheck` runs in the tree, which it may write to. */
const copyOf = (main: string, home: string): string => `${treeOf(main, home)}~review`;

/** A tree that can't be had: nothing was landed, and why. */
export class TreeRefused extends Error {}

/** A builder's worktree: the main checkout, its folder and its branch. */
export type Home = { main: string; home: string; branch: string };

// ---- who holds a tree -------------------------------------------------------

const marksDir = (main: string) => join(main, ".loops", ".landing-trees");
const GROUP = "~group";
const LAND = "~land";

type Mark = { file: string; pid: number };
/** The files of the marks `<NAME>.<pid>`. */
function marksOf(main: string, name: string): Mark[] {
  const dir = marksDir(main);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((file: string) => {
    const pid = file.startsWith(`${name}.`) ? file.slice(name.length + 1) : "";
    return /^[0-9]+$/.test(pid) ? [{ file: join(dir, file), pid: Number(pid) }] : [];
  });
}
const writer = (main: string, m: Mark) => writerOf(m.file, m.pid, { fileNow: () => fsNow(marksDir(main)) });

/**
 * A marked group: `live`, `gone`, or `unknown` where its leader can't be read. With the leader gone its
 * number is no other process's while a member is left, so what is found under it is still the group.
 */
function groupState(main: string, m: Mark): "live" | "gone" | "unknown" {
  const { state } = writer(main, m);
  if (state !== "gone") return state === "running" ? "live" : "unknown";
  return processProbe(m.pid).state === "gone" && groupAlive(m.pid) ? "live" : "gone";
}

/** The landing of HOME that runs: its owner's pid, else that of a `land` a killed one left; null for none. */
export function landingLive(main: string, home: string): { pid: number; land: boolean } | null {
  const name = basename(home);
  const owner = marksOf(main, name).find((m) => writer(main, m).state !== "gone");
  if (owner) return { pid: owner.pid, land: false };
  const land = marksOf(main, `${name}${LAND}`).find((m) => groupState(main, m) !== "gone");
  return land ? { pid: land.pid, land: true } : null;
}

/** HOME's tree taken for this process, or refused: a landing of it runs. */
function take({ main, home, branch }: Home): void {
  const dir = marksDir(main);
  const name = basename(home);
  mkdirSync(dir, { recursive: true });
  // Held for this step alone: it is synchronous, and a landing isn't.
  withLock(join(dir, `${name}~lock`), () => {
    const live = landingLive(main, home);
    if (live)
      throw new TreeRefused(
        live.land
          ? `a \`risa land\` of ${branch} still runs (pid ${live.pid}), left by a landing that was killed: wait for it to end, then run the same command again`
          : `a landing of ${branch} runs already (pid ${live.pid}): one at a time; wait for it to end`,
      );
    for (const m of marksOf(main, name)) rmSync(m.file, { force: true });
    nameWriter(join(dir, `${name}.${process.pid}`));
  });
}

/** HOME's groups of checks still running ended, and their marks gone; one whose leader can't be read refuses. */
async function endChecks(main: string, home: string): Promise<void> {
  const marks = marksOf(main, `${basename(home)}${GROUP}`);
  const states = marks.map((m) => ({ ...m, state: groupState(main, m) }));
  const unread = states.find((m) => m.state === "unknown");
  if (unread)
    throw new TreeRefused(
      `whether a check of an earlier landing still runs in its worktree can't be read (pid ${unread.pid}): run the same command again, or end that process`,
    );
  const live = states.filter((m) => m.state === "live").map((m) => m.pid);
  if (live.length) await endGroups(live, GRACE_MS);
  for (const m of marks) rmSync(m.file, { force: true });
}

/** This process's hold on HOME's tree, and every mark of its groups, let go. */
function letGo(main: string, home: string): void {
  const name = basename(home);
  for (const kind of [GROUP, LAND])
    for (const m of marksOf(main, name + kind)) rmSync(m.file, { force: true });
  rmSync(join(marksDir(main), `${name}.${process.pid}`), { force: true });
}

// ---- making and removing one ------------------------------------------------

/** What removing a tree is told: a hook's environment, and where a line goes. */
type Say = { env: Env; say: (line: string) => void };

/**
 * HOME's tree removed, whatever it holds, whoever asks: first the databases a landing check made for it
 * (the testDb hook, by the folder's name), as `risa rm` drops a worktree's. None there: nothing.
 */
export function removeTree(main: string, home: string, { env, say }: Say): void {
  const tree = treeOf(main, home);
  const git = gitIn(main, "ignore");
  if (existsSync(tree) && hasHook("testDb", env)) {
    const dropped = runHook("testDb", ["drop", basename(tree)], { env });
    if (!dropped.ok)
      say(
        `couldn't drop the test databases of ${tree} (exit ${dropped.status}): ${dropped.err || dropped.out}`,
      );
  }
  for (const dir of [copyOf(main, home), tree])
    if (existsSync(dir) && git("worktree", "remove", "--force", "--force", dir) === null)
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  if (git("worktree", "prune") === null)
    say(`git couldn't prune its list of worktrees in ${main}: it may still list ${tree}`);
}

/** A copy of the commit AT for a reader alone, no packages in it: its folder. It goes with HOME's tree. */
export function readCopy(main: string, home: string, at: string): string {
  const dir = copyOf(main, home);
  if (gitIn(main)("worktree", "add", "--quiet", "--detach", dir, at) === null)
    throw new Error(`the code review's copy of ${at.slice(0, 7)} couldn't be made in ${dir}`);
  return dir;
}

/**
 * What a killed landing of HOME left, gone for good as HOME goes: its checks still running ended, then the
 * tree and the marks. It holds the tree meanwhile, as a landing does. Throws TreeRefused, the tree left,
 * beside a landing that runs, or where a check's state can't be read.
 */
export async function dropLeftover(at: Home, o: Say): Promise<void> {
  const { main, home } = at;
  take(at);
  try {
    await endChecks(main, home);
    removeTree(main, home, o);
    letGo(main, home);
  } finally {
    rmSync(join(marksDir(main), `${basename(home)}.${process.pid}`), { force: true });
  }
}

const commitOf = (main: string, ref: string) =>
  gitIn(main, "ignore")("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
const holds = (main: string, ref: string, commit: string) =>
  gitIn(main, "ignore")("merge-base", "--is-ancestor", commit, ref) !== null;

/** The commit of BRANCH's landing branch where none of REFS holds it; "" where one does, or it isn't there. */
function unheld(main: string, branch: string, refs: string[]): string {
  const at = commitOf(main, `refs/heads/${landingRef(branch)}`);
  return at && !refs.some((r) => holds(main, r, at)) ? at : "";
}
/** Where BRANCH's work may be once BRANCH goes. */
const homes = (branch: string, trunk: string) => [
  `refs/heads/${branch}`,
  `refs/heads/${trunk}`,
  `refs/remotes/origin/${trunk}`,
];
/** BRANCH's landing branch deleted at the commit it was read at, but where none of REFS holds that; true while it is kept. */
function dropWhere(main: string, branch: string, refs: string[]): boolean {
  if (unheld(main, branch, refs)) return true;
  const ref = `refs/heads/${landingRef(branch)}`;
  const at = commitOf(main, ref);
  return !!at && gitIn(main)("update-ref", "-d", ref, at) === null;
}

/** BRANCH's landing branch where it holds commits that neither BRANCH nor the TRUNK has, else "". */
export const landingAhead = (main: string, branch: string, trunk: string): string =>
  unheld(main, branch, homes(branch, trunk)) && landingRef(branch);

/** As BRANCH goes: its landing branch gone with it, true where it is kept instead (landingAhead). */
export const dropLandingRef = (main: string, branch: string, trunk: string): boolean =>
  dropWhere(main, branch, homes(branch, trunk));

/**
 * While BRANCH stays: its landing branch gone once BRANCH itself holds its commits. The trunk's holding
 * them isn't enough: a sync skips a trunk that brings nothing risky, and BRANCH would never get them.
 */
const dropOwn = (main: string, branch: string): boolean => dropWhere(main, branch, [`refs/heads/${branch}`]);

/** dropOwn for a sync in HOME, but beside a landing that took the tree meanwhile: the branch is then that one's. */
export function dropHeldRef({ main, home, branch }: Home): void {
  const dir = marksDir(main);
  mkdirSync(dir, { recursive: true });
  withLock(join(dir, `${basename(home)}~lock`), () => {
    if (!landingLive(main, home)) dropOwn(main, branch);
  });
}

/** What a landing opens its tree with. */
export type Opening = Home & {
  /** the commit that lands: HOME's own when the landing was started */
  at: string;
  config: Config;
  env: Env;
  groups: Groups;
  /** the install's log */
  log: string;
  /** a log's last lines */
  tail: (file: string) => string;
  say: (line: string) => void;
};

/** An open tree: its folder, and how it is closed, once however often it is asked. */
export type Tree = { dir: string; close: () => Promise<void> };

/** The project's packages installed in DIR: null, or its last lines on a failure. */
export async function installIn(dir: string, o: Pick<Opening, "config" | "env" | "groups" | "log" | "tail">) {
  const code = await o.groups.run("bash", ["-c", o.config.commands.install], {
    cwd: dir,
    env: o.env,
    log: o.log,
  });
  return code === 0 ? null : `commands.install: exit ${code}: the end of ${o.log}\n${o.tail(o.log)}`;
}

/** The landing's worktree at o.at, ready to work in. Throws TreeRefused, no tree left behind. */
export async function openTree(o: Opening): Promise<Tree> {
  const { main, home, branch, at, groups, say } = o;
  const dir = treeOf(main, home);
  take(o);
  const marks = marksDir(main);
  const mark = (pid: number, land: boolean) => join(marks, `${basename(home)}${land ? LAND : GROUP}.${pid}`);
  let closing: Promise<void> | null = null;
  const close = () => (closing ??= closeTree(o));
  try {
    await endChecks(main, home);
  } catch (e) {
    // The marks stay, and the tree a check may still run in.
    rmSync(join(marks, `${basename(home)}.${process.pid}`), { force: true });
    throw e;
  }
  try {
    groups.watch({
      started: (pid, land) => writeFileSync(mark(pid, land), ""),
      // What a check left running keeps the mark: the close ends it.
      ended: (pid, land) => groupAlive(pid) || rmSync(mark(pid, land), { force: true }),
      stopped: close,
    });
    removeTree(main, home, o);
    const git = (where: string, ...args: string[]) => {
      const r = spawnSync("git", ["-C", where, ...args], { encoding: "utf8" });
      return { ok: r.status === 0, said: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
    };
    // Detached until it holds all it starts from, so a kill on the way never moves the kept branch.
    const added = git(main, "worktree", "add", "--quiet", "--detach", dir, at);
    if (!added.ok) throw new TreeRefused(`the landing's worktree ${dir} couldn't be made: ${added.said}`);
    const kept = commitOf(main, `refs/heads/${landingRef(branch)}`);
    if (kept && !holds(main, at, kept)) {
      const topic = branch.slice(branch.indexOf("/") + 1);
      const subject = `chore(${topic}): merge what an earlier landing added`;
      const words = ["-m", subject, "-m", `${LANDED_TRAILER}: ${branch}`];
      // --no-verify: a project's hook may need the packages, which come next; every check reads the result.
      const merged = git(dir, "merge", "--quiet", "--no-ff", "--no-verify", ...words, kept);
      if (!merged.ok)
        throw new TreeRefused(
          `an earlier landing of ${branch} left commits on ${landingRef(branch)} that don't merge with it: run \`risa sync\` in ${home}, resolve the conflict, commit, then run the same command again\n${merged.said}`,
        );
      say(`check-and-land: merged what an earlier landing of ${branch} added`);
    }
    const on = git(dir, "checkout", "--quiet", "-B", landingRef(branch));
    if (!on.ok) throw new TreeRefused(`${landingRef(branch)} couldn't be made in ${dir}: ${on.said}`);
    const failed = await installIn(dir, o);
    if (failed)
      throw new TreeRefused(
        `the project's packages couldn't be installed in the landing's worktree\n${failed}`,
      );
    return { dir, close };
  } catch (e) {
    groups.watch(null);
    try {
      // An install that failed may have left children of its own writing there.
      await endChecks(main, home);
      removeTree(main, home, o);
      dropOwn(main, branch);
      letGo(main, home);
    } finally {
      rmSync(join(marks, `${basename(home)}.${process.pid}`), { force: true });
    }
    throw e;
  }
}

/**
 * The builder's branch moved up to what the landing added, by a fast-forward alone, and only where the
 * builder committed nothing since AT and holds no check or browser lease. "" when it holds all of it, else
 * the line that says how it gets the rest.
 */
export function handBack({ main, home, branch, at, env }: Home & { at: string; env: Env }): string {
  const tip = commitOf(main, `refs/heads/${landingRef(branch)}`);
  // A landing may have taken the branch away with it.
  if (!tip || !commitOf(main, `refs/heads/${branch}`) || holds(main, `refs/heads/${branch}`, tip)) return "";
  const later = (why: string) =>
    `${branch} doesn't hold what this landing added yet (${why}): the next \`risa sync\` in ${home} brings it in`;
  const git = gitIn(home, "ignore");
  if (git("rev-parse", "HEAD") !== at || git("branch", "--show-current") !== branch)
    return later("it has commits of its own since");
  for (const kind of ["check", "browser"]) {
    const words = ["wait", kind, "--worktree", basename(home), "--timeout", "0"];
    const free = spawnSync(join(import.meta.dirname, "../lease.sh"), words, {
      cwd: main,
      env,
      stdio: "ignore",
    });
    if (free.status !== 0) return later(`a ${kind} runs in ${home}`);
  }
  // Git refuses by itself over an uncommitted change to a file it would write.
  if (git("merge", "--quiet", "--ff-only", tip) === null) return later("a file of it is changed there");
  const where = { main, loops: join(main, ".loops"), branch, base: at };
  return lib(where, 'relink_types "$1" "$2"', home, at).out;
}

/**
 * The landing over: its groups ended, its commits handed back, the tree and its hold gone. What goes wrong
 * here is said and changes nothing of how the landing ended; the next one clears what is left.
 */
async function closeTree(o: Opening): Promise<void> {
  const { main, home, branch, groups, say } = o;
  groups.watch(null);
  try {
    await endChecks(main, home);
    const line = handBack(o);
    if (line) say(line);
    removeTree(main, home, o);
    dropOwn(main, branch);
    letGo(main, home);
  } catch (e) {
    rmSync(join(marksDir(main), `${basename(home)}.${process.pid}`), { force: true });
    say(
      `the landing's worktree ${treeOf(main, home)} is left, for the next landing to clear: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
