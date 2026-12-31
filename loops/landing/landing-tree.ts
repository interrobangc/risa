// The worktree a landing of `risa check-and-land` works in, its own: `.loops/.land-<the builder's folder>`,
// on the local branch `landing/<branch>`, which starts at the commit the landing was started on. This module
// alone makes and removes one (PAGE.md, _A landing, start to end_).
//
//   holdLanding takes the tree (one landing of a builder's worktree at a time), reads the commit that lands
//               and makes `landing/<branch>`: from there nothing the builder does reaches the landing
//   openTree    clears what a killed landing left, makes the held tree at the commit and installs the
//               project's packages there
//   closeTree   gives the builder's branch what the landing added (handBack), then removes the tree
//   landingLive whether a landing of a builder's worktree runs
//   holdTree    what a killed landing left, removed as the builder's worktree goes (`risa rm`), which keeps the
//               tree from any landing until releaseTree
//
// `risa pr`, `review` and `land` are told of the tree by LANDING_TREE (landing-ref.ts), which goes no
// further: a project's own command may start a landing of its own (this repo's tests do).
//
// Only the landing's own steps move `landing/<branch>`: whatever runs a project's own command there (a hook, a
// check) runs with the worktree on no branch (Tree.apart), so a commit it makes is on none, a KILL then included.
//
// Who holds a tree is in `.loops/.landing-trees/`: the owner's file `<folder>.<pid>`, and an empty mark for
// each process group the attempt started, `<folder>~group.<pid>`, or `<folder>~land.<pid>` for its `land`
// (no branch's name has a `~`). A group outlives a KILL of its owner: the next landing ends a check's
// before it removes the tree under it, and is refused while a `land` still runs, which is never killed.
import { mkdirSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { ConfigError, configPath, loadConfig } from "../config/config.ts";
import { hasHook, runHook } from "../config/hooks.ts";
import { fsNow, withLock } from "../shared/lock.ts";
import { nameWriter, processProbe, writerOf } from "../shared/processes.ts";
import { endGroups, groupAlive } from "../shared/run-group.ts";
import type { Groups } from "./check-groups.ts";
import { gitIn } from "./phase-run.ts";
import { landedLine, landingRef, treeName } from "./landing-ref.ts";
import { lib } from "./shell-lib.ts";

type Env = NodeJS.ProcessEnv;
type Config = ReturnType<typeof loadConfig>["config"];

/** A check's group left by a killed landing: from its TERM to its KILL. */
const GRACE_MS = 5000;

/** The landing's worktree for the builder's worktree HOME. */
export const treeOf = (main: string, home: string): string => join(main, ".loops", treeName(basename(home)));

/** The copy of the commit the GitHub tests' check reads while `hooks.landCheck` runs in the tree, which it may write to. */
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

/** HOME's tree taken for the process PID, or refused: a landing of it runs. */
function take({ main, home, branch }: Home, pid = process.pid): void {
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
          : `a landing of ${branch} runs already, or its removal does (pid ${live.pid}): one at a time; wait for it to end`,
      );
    for (const m of marksOf(main, name)) rmSync(m.file, { force: true });
    nameWriter(join(dir, `${name}.${pid}`), undefined, pid);
  });
}

/**
 * Where a landing of BRANCH started: the commit its own branch stood at first, kept as long as that branch, so that what
 * the landing added is told from what it was started on. The builder may take that back (an amend, a reset).
 */
const startRef = (branch: string) => `refs/risa/landing-start/${branch}`;

/** BRANCH's landing branch as it is: its commit, where it started ("" when that wasn't kept), and whether it added any since. */
type Left = { tip: string; start: string; added: boolean };
function leftOf(main: string, branch: string): Left | null {
  const tip = commitOf(main, `refs/heads/${landingRef(branch)}`);
  if (!tip) return null;
  const start = commitOf(main, startRef(branch)) ?? "";
  return { tip, start, added: tip !== start };
}

/** Git's ref updates LINES in MAIN, all of them or none: "", or git's reason. */
function moveRefs(main: string, lines: string[]): string {
  const input = `${lines.join("\n")}\n`;
  const r = spawnSync("git", ["-C", main, "update-ref", "--stdin"], { input, encoding: "utf8" });
  return r.status === 0 ? "" : (r.stderr ?? "").trim() || `exit ${r.status}`;
}
/** BRANCH's landing branch LEFT gone, with where it started: "", or a line saying why it is still there. */
function dropLeft(main: string, branch: string, { tip, start }: Left): string {
  const ref = landingRef(branch);
  const why = moveRefs(main, [
    `delete refs/heads/${ref} ${tip}`,
    ...(start ? [`delete ${startRef(branch)}`] : []),
  ]);
  return (
    why &&
    `${ref} couldn't be deleted, and ${branch} isn't pushed beside it until the next sync or landing deletes it: ${why}`
  );
}

/**
 * What a landing over since added to BRANCH, for a sync at INTO: `commit` to merge, "" with nothing to bring;
 * `withdrawn` says where it stands on a commit INTO no longer has, which merging would bring back unasked.
 */
export function landingLeft(
  main: string,
  branch: string,
  into: string,
): { commit: string; withdrawn: string } {
  const left = leftOf(main, branch);
  if (!left?.added) return { commit: "", withdrawn: "" };
  const { tip, start } = left;
  const back = start && !holds(main, into, start) && !holds(main, into, tip);
  return { commit: tip, withdrawn: back ? withdrawnLine(branch, start) : "" };
}
const withdrawnLine = (branch: string, start: string) =>
  `an earlier landing of ${branch} added commits to ${start.slice(0, 7)}, which ${branch} no longer has: \`git merge ${landingRef(branch)}\` takes both back, \`git branch -D ${landingRef(branch)}\` drops both; then run the same command again`;

/** A landing begun: the commit it is of, and how it is let go of where it goes no further. */
export type Hold = { at: string; letGo(): void };

/**
 * A landing of BRANCH begun by this process: HOME's tree taken, the commit HOME is at read, and the landing's
 * branch made there, which keeps the dispatcher from pushing a newer commit to the pull request
 * (dispatch/step-branch-push.ts) and which no sync drops while the tree is held. One an earlier landing added
 * to stays as it is: openTree merges it. SAY is told what letting go leaves. Throws TreeRefused, nothing taken.
 */
export function holdLanding(where: Home & { say(line: string): void }): Hold {
  const { main, home, branch, say } = where;
  take(where);
  let made: Left | null = null;
  const letGo = () => {
    // Once the tree is let go of, the branch may be the next landing's.
    if (!existsSync(join(marksDir(main), `${basename(home)}.${process.pid}`))) return;
    const left = made && dropLeft(main, branch, made);
    if (left) say(left);
    releaseTree(main, home);
  };
  try {
    const at = gitIn(home, "ignore")("rev-parse", "--verify", "HEAD^{commit}");
    if (!at) throw new TreeRefused(`the commit ${home} is at can't be read`);
    const { withdrawn } = landingLeft(main, branch, at);
    if (withdrawn) throw new TreeRefused(withdrawn);
    const left = leftOf(main, branch);
    if (!left?.added) {
      const ref = `refs/heads/${landingRef(branch)}`;
      const why = moveRefs(main, [
        left ? `update ${ref} ${at} ${left.tip}` : `create ${ref} ${at}`,
        `update ${startRef(branch)} ${at}`,
      ]);
      if (why) throw new TreeRefused(`${landingRef(branch)} couldn't be made: ${why}`);
      made = { tip: at, start: at, added: false };
    }
    return { at, letGo };
  } catch (e) {
    letGo();
    throw e;
  }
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

/** The hold of the process PID on HOME's tree let go. */
export function releaseTree(main: string, home: string, pid = process.pid): void {
  rmSync(join(marksDir(main), `${basename(home)}.${pid}`), { force: true });
}

/** This process's hold on HOME's tree, and every mark of its groups, let go. */
function letGo(main: string, home: string): void {
  const name = basename(home);
  for (const kind of [GROUP, LAND])
    for (const m of marksOf(main, name + kind)) rmSync(m.file, { force: true });
  releaseTree(main, home);
}

// ---- making and removing one ------------------------------------------------

/**
 * ENV for work in DIR: a config found in a checkout (not one named by the user) is then DIR's own, so that
 * an edit of the builder's to its copy meanwhile is no part of the landing.
 */
export function envIn(env: Env, dir: string): Env {
  if (env.RISA_CONFIG && env.RISA_CONFIG !== env.RISA_CONFIG_FOUND) return env;
  const own = configPath(env, dir);
  return { ...env, RISA_CONFIG: own, RISA_CONFIG_FOUND: own };
}

/** The config of the checkout DIR as it is now, a landing's own: read again once a step has moved its commit. */
export function configOf(env: Env, dir: string): Config {
  try {
    return loadConfig({ path: configPath(envIn(env, dir), dir) }).config;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    throw new TreeRefused(`the config of the commit that lands doesn't load: ${e.message}`);
  }
}

/** What removing a tree is told: a hook's environment, and where a line goes. */
type Say = { env: Env; say: (line: string) => void };

/**
 * HOME's tree removed, whatever it holds, whoever asks: first the databases a landing check made for it
 * (the testDb hook, by the folder's name), as `risa rm` drops a worktree's. The hook is the tree's own config's:
 * the builder may be editing theirs. None there: nothing.
 */
export function removeTree(main: string, home: string, { env, say }: Say): void {
  const tree = treeOf(main, home);
  const git = gitIn(main, "ignore");
  const left = (why: string) => say(`couldn't drop the test databases of ${tree} (${why}`);
  try {
    if (existsSync(tree) && hasHook("testDb", env, tree)) {
      const dropped = runHook("testDb", ["drop", basename(tree)], { env, from: tree });
      if (!dropped.ok) left(`exit ${dropped.status}): ${dropped.err || dropped.out}`);
    }
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    left(`its config doesn't load): ${e.message}`);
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
    throw new Error(`the checks' copy of ${at.slice(0, 7)} couldn't be made in ${dir}`);
  return dir;
}

/**
 * HOME about to go: its tree held for the process PID, the removal's, so that no landing starts meanwhile, and
 * what a killed landing left gone for good, its checks still running ended first. The hold ends with that
 * process, or by releaseTree. Throws TreeRefused, the tree left and not held, beside a landing that runs, or
 * where a check's state can't be read.
 */
export async function holdTree(at: Home, pid: number, o: Say): Promise<void> {
  const { main, home } = at;
  take(at, pid);
  try {
    await endChecks(main, home);
    removeTree(main, home, o);
  } catch (e) {
    releaseTree(main, home, pid);
    throw e;
  }
}

const commitOf = (main: string, ref: string) =>
  gitIn(main, "ignore")("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
const holds = (main: string, ref: string, commit: string) =>
  gitIn(main, "ignore")("merge-base", "--is-ancestor", commit, ref) !== null;

/** Whether BRANCH's landing branch LEFT has commits the landing added that none of REFS holds. */
const unheld = (main: string, left: Left | null, refs: string[]): boolean =>
  !!left?.added && !refs.some((r) => holds(main, r, left.tip));
/** Where BRANCH's work may be once BRANCH goes. */
const homes = (branch: string, trunk: string) => [
  `refs/heads/${branch}`,
  `refs/heads/${trunk}`,
  `refs/remotes/origin/${trunk}`,
];
/** Whether a landing branch is still there, and dropLeft's line where that is not for the commits it holds. */
type Kept = { kept: boolean; why: string };
/** BRANCH's landing branch deleted at the commit it was read at, but where it is unheld by REFS. */
function dropWhere(main: string, branch: string, refs: string[]): Kept {
  const left = leftOf(main, branch);
  if (!left) return { kept: false, why: "" };
  if (unheld(main, left, refs)) return { kept: true, why: "" };
  const why = dropLeft(main, branch, left);
  return { kept: why !== "", why };
}

/** BRANCH's landing branch where it holds commits that neither BRANCH nor the TRUNK has, else "". */
export const landingAhead = (main: string, branch: string, trunk: string): string =>
  unheld(main, leftOf(main, branch), homes(branch, trunk)) ? landingRef(branch) : "";

/** As BRANCH goes: its landing branch gone with it, or kept (landingAhead). */
export const dropLandingRef = (main: string, branch: string, trunk: string): Kept =>
  dropWhere(main, branch, homes(branch, trunk));

/**
 * While BRANCH stays: its landing branch gone once BRANCH itself holds its commits. The trunk's holding
 * them isn't enough: a sync skips a trunk that brings nothing risky, and BRANCH would never get them.
 */
const dropOwn = (main: string, branch: string): string =>
  dropWhere(main, branch, [`refs/heads/${branch}`]).why;

/** dropOwn for a sync in HOME, but beside a landing that took the tree meanwhile: the branch is then that one's. Its line. */
export function dropHeldRef({ main, home, branch }: Home): string {
  const dir = marksDir(main);
  mkdirSync(dir, { recursive: true });
  return withLock(join(dir, `${basename(home)}~lock`), () =>
    landingLive(main, home) ? "" : dropOwn(main, branch),
  );
}

/** What a landing opens its tree with. */
export type Opening = Home & {
  /** the landing begun, by this process */
  hold: Hold;
  env: Env;
  groups: Groups;
  /** the install's log */
  log: string;
  /** a log's last lines */
  tail: (file: string) => string;
  say: (line: string) => void;
};

/** An open tree. */
export type Tree = {
  dir: string;
  /** closes it, once however often it is asked */
  close(): Promise<void>;
  /** takes the worktree off the landing's branch, for a command that isn't the landing's own */
  apart(): void;
  /** puts it back on the branch, which stands where it stood: what was committed since is dropped, what was changed is kept */
  rejoin(): void;
  /** puts it back, or keeps it, at the commit TIP, with all else dropped */
  reset(tip: string): void;
  /** moves the branch to the commit the worktree is at: the landing's own, made while apart */
  adopt(): void;
};

/** The project's packages installed in DIR: null, or its last lines on a failure. */
export async function installIn(
  dir: string,
  o: Pick<Opening, "env" | "groups" | "log" | "tail"> & { config: Config },
) {
  const code = await o.groups.run("bash", ["-c", o.config.commands.install], {
    cwd: dir,
    env: o.env,
    log: o.log,
    alone: true,
  });
  return code === 0 ? null : `commands.install: exit ${code}: the end of ${o.log}\n${o.tail(o.log)}`;
}

/** The held landing's worktree, ready to work in. Throws TreeRefused, no tree left behind and the hold let go. */
export async function openTree(o: Opening): Promise<Tree> {
  const { main, home, branch, hold, env, groups, say } = o;
  const { at } = hold;
  const dir = treeOf(main, home);
  const marks = marksDir(main);
  const mark = (pid: number, land: boolean) => join(marks, `${basename(home)}${land ? LAND : GROUP}.${pid}`);
  let closing: Promise<void> | null = null;
  const close = () => (closing ??= closeTree(o));
  try {
    await endChecks(main, home);
  } catch (e) {
    // The marks stay, and the tree a check may still run in.
    hold.letGo();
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
      const words = ["-m", subject, "-m", landedLine(branch, kept)];
      // --no-verify: a project's hook may need the packages, which come next; every check reads the result.
      const merged = git(dir, "merge", "--quiet", "--no-ff", "--no-verify", ...words, kept);
      if (!merged.ok)
        throw new TreeRefused(
          `an earlier landing of ${branch} left commits on ${landingRef(branch)} that don't merge with it: run \`risa sync\` in ${home}, resolve the conflict, commit, then run the same command again\n${merged.said}`,
        );
      say(`check-and-land: merged what an earlier landing of ${branch} added`);
    }
    // Before the branch: killed between the two, what an earlier landing added still reads as added.
    const why = moveRefs(main, [`update ${startRef(branch)} ${at}`]);
    if (why) throw new TreeRefused(`where ${landingRef(branch)} starts couldn't be kept: ${why}`);
    const on = git(dir, "checkout", "--quiet", "-B", landingRef(branch));
    if (!on.ok) throw new TreeRefused(`${landingRef(branch)} couldn't be made in ${dir}: ${on.said}`);
    const inTree = (...args: string[]) => {
      const r = git(dir, ...args);
      if (!r.ok) throw new Error(`git ${args.join(" ")} failed in ${dir}: ${r.said}`);
      return r.said;
    };
    const ref = landingRef(branch);
    const reset = (tip: string) => {
      inTree("checkout", "--quiet", "--force", "-B", ref, tip);
      inTree("clean", "--quiet", "-fd");
    };
    const adopt = () => void inTree("checkout", "--quiet", "-B", ref);
    const apart = () => void inTree("checkout", "--quiet", "--detach");
    const rejoin = () => {
      const own = commitOf(main, `refs/heads/${ref}`) ?? "";
      if (inTree("rev-parse", "HEAD") === own) adopt();
      else reset(own);
    };
    apart();
    const failed = await installIn(dir, { ...o, config: configOf(env, dir) });
    if (failed)
      throw new TreeRefused(
        `the project's packages couldn't be installed in the landing's worktree\n${failed}`,
      );
    rejoin();
    return { dir, close, apart, rejoin, reset, adopt };
  } catch (e) {
    groups.watch(null);
    try {
      // An install that failed may have left children of its own writing there.
      await endChecks(main, home);
      removeTree(main, home, o);
      const left = dropOwn(main, branch);
      if (left) say(left);
      letGo(main, home);
    } finally {
      releaseTree(main, home);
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
  const left = leftOf(main, branch);
  // It added nothing: where the builder's lacks the commit, they took it back themselves.
  if (!left?.added) return "";
  const { tip } = left;
  // A landing may have taken the branch away with it.
  if (!commitOf(main, `refs/heads/${branch}`) || holds(main, `refs/heads/${branch}`, tip)) return "";
  const later = (why: string) =>
    `${branch} doesn't hold what this landing added yet (${why}): the next \`risa sync\` in ${home} brings it in`;
  const git = gitIn(home, "ignore");
  if (git("rev-parse", "HEAD") !== at || git("branch", "--show-current") !== branch)
    return later("it has commits of its own since");
  // Their config may be half written: the tree's own is asked, while it is there.
  const own = existsSync(treeOf(main, home)) ? envIn(env, treeOf(main, home)) : env;
  for (const kind of ["check", "browser"]) {
    const words = ["wait", kind, "--worktree", basename(home), "--timeout", "0"];
    const free = spawnSync(join(import.meta.dirname, "../lease.sh"), words, {
      cwd: main,
      env: own,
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
 * The landing over: its groups ended, its commits handed back, the tree and its hold gone. What goes wrong here is said and changes nothing of how the landing ended; the next one clears what is left.
 */
async function closeTree(o: Opening): Promise<void> {
  const { main, home, branch, hold, groups, say } = o;
  groups.watch(null);
  try {
    await endChecks(main, home);
    const line = handBack({ ...o, at: hold.at });
    if (line) say(line);
    removeTree(main, home, o);
    const left = dropOwn(main, branch);
    if (left) say(left);
    letGo(main, home);
  } catch (e) {
    releaseTree(main, home);
    say(
      `the landing's worktree ${treeOf(main, home)} is left, for the next landing to clear: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
