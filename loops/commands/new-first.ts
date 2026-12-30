// new-first.ts: what build's order of a start (build/new-start.ts: newFirst, newSlice) and its adding of the
// worktree (build/new-rules.ts: worktreeAdd) read and do for commands/new.sh, each handed as a function so it
// runs when a rule gets to it, as the script ran it: git's answers about the branches and the base, the
// folders, the start's read, the registry's word on a replan, the start's probe, the side's names. Its acts
// are git's: a behind base's forward, an old hotfix branch's move, the worktree's adding.
//
// A read whose failure ended the script (it ran under `set -e`) ends the front the same way: the command's own
// words on stderr and its exit (Ended), nothing made.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AddFacts,
  ForwardFacts,
  LastFacts,
  NewFirstFacts,
  Prefixes,
  SliceFacts,
} from "../build/door.ts";
import { newRules } from "../build/door.ts";
import { idleDownTopics, sessionsDirFor } from "../sessions/door.ts";
import { clearLocks, endable } from "../shared/ref-writer.ts";
import { sh } from "../shared/shell-word.ts";
import { type Asked, Ended, captured } from "./rm-read.ts";

// The programs a start runs, each by a path written out: the fixtures' walk of what a script reaches reads them here.
const SLICE_FRONT = fileURLToPath(new URL("./slice-front.ts", import.meta.url));
const CLOSE_VERDICT = fileURLToPath(new URL("./close-verdict.ts", import.meta.url));
const PROBE = fileURLToPath(new URL("./slice-probe-front.ts", import.meta.url));
const CROSS = fileURLToPath(new URL("../landing/cross.ts", import.meta.url));

const require = createRequire(import.meta.url);

/** A topic's plan or PRD file in a checkout, as planning names it; planning loads on the first call, so a start that reads no plan loads none of it. */
const planFile = (plans: string, topic: string, kind: "plan" | "prd") =>
  (require("../planning/door.ts") as typeof import("../planning/door.ts")).planFile(
    { paths: { plans } },
    topic,
    kind,
  );

/** A line on stdout, written at once: what a child says after it comes after it. */
export const say = (line: string) => void writeSync(1, `${line}\n`);

/** How a child ended, as the shell counted it. */
const codeOf = (r: { status: number | null }) => r.status ?? 1;

type Quiet = "inherit" | "ignore";

/** git ARGS in DIR: whether it ended well and what it printed. ERR: "ignore" where the script dropped git's words. */
function git(dir: string, args: string[], err: Quiet = "inherit") {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", err],
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: captured(r.stdout ?? ""), code: codeOf(r) };
}

/** Whether all of REF is in BASE already. Git answers 0 or 1; anything else ends the front with git's words. */
function leftover(dir: string, ref: string, base: string): boolean {
  // Git's own status, not the shell's count of it: one ended by a signal has none, and is no answer.
  const r = spawnSync("git", ["-C", dir, "merge-base", "--is-ancestor", ref, base], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  say(
    `new: git couldn't tell whether ${ref} is in ${base} already (${r.signal ?? r.error?.message ?? `exit ${r.status}`})`,
  );
  throw new Ended(codeOf(r));
}

/** git's answer in DIR; a failure ends the front with git's words and exit. */
function mustGit(dir: string, args: string[]): string {
  const r = git(dir, args);
  if (!r.ok) throw new Ended(r.code);
  return r.out;
}

/** A program of this release, as the script started it (the `node` its PATH finds): what it printed, and how it ended. */
function node(
  file: string,
  args: string[],
  at: { input?: string; stdin?: number; err?: "inherit" | "pipe"; env?: NodeJS.ProcessEnv } = {},
) {
  const r = spawnSync("node", [file, ...args], {
    env: at.env ?? process.env,
    input: at.input,
    encoding: "utf8",
    stdio: [at.stdin ?? (at.input === undefined ? "inherit" : "pipe"), "pipe", at.err ?? "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: codeOf(r), out: captured(r.stdout ?? ""), said: captured(r.stderr ?? "") };
}

/** The last `KEY=value` line of TEXT, "" for none: lib.sh's `fact`. */
const fact = (key: string, text: string) =>
  text
    .split("\n")
    .filter((l) => l.startsWith(`${key}=`))
    .at(-1)
    ?.slice(key.length + 1) ?? "";

export const prefixesOf = (a: Asked): Prefixes => {
  const [prd = "", slice = "", plan = "", hotfix = ""] = (a.prefixes ?? "").split(" ");
  return { prd, slice, plan, hotfix };
};

/** A count git gave, as the shell's arithmetic read it. */
const count = (text: string) => Number(text);

/**
 * The base a new prd/, plan/ or hotfix worktree is cut from (fleet-reconciler): origin's trunk, fetched now,
 * when the repository has an `origin`, so work never starts from a stale local trunk; with none, the local
 * trunk. A fetch that fails is thrown as its one line: nothing is cut from a trunk that may be behind.
 */
export function originBase(a: Asked): string {
  const { main = "", trunk = "" } = a;
  if (!git(main, ["remote", "get-url", "origin"], "ignore").ok) return trunk;
  const r = spawnSync("git", ["-C", main, "fetch", "--quiet", "origin", trunk], {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (r.status !== 0) {
    const said =
      captured(r.stderr ?? "")
        .split("\n")
        .pop() || `exit ${codeOf(r)}`;
    throw new Error(
      `origin's ${trunk} couldn't be fetched (${said}): nothing is cut from a ${trunk} that may be behind`,
    );
  }
  return `origin/${trunk}`;
}

/** The trunk a behind base is forwarded to: origin's as last fetched, where there is one, else the local one. */
const trunkRefOf = (main: string, trunk: string) =>
  git(main, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${trunk}^{commit}`], "ignore").ok
    ? `origin/${trunk}`
    : trunk;

/** What a behind base's forward reads and does. */
export function forwardFacts(a: Asked): ForwardFacts {
  const { main = "", topic = "" } = a;
  const trunk = trunkRefOf(main, a.trunk ?? "");
  const base = `${prefixesOf(a).prd}${topic}`;
  return {
    kind: a.kind ?? "",
    baseOpt: a["base-opt"] ?? "",
    base,
    trunk,
    prdCmd: a["prd-cmd"] ?? "",
    trunkThere: () => git(main, ["rev-parse", "--verify", "--quiet", `${trunk}^{commit}`]).ok,
    behind: () => {
      const r = git(main, ["rev-list", "--count", `${base}..${trunk}`], "ignore");
      return count(r.ok ? r.out : `${r.out}0`);
    },
    ahead: () => {
      const r = git(main, ["rev-list", "--count", `${trunk}..${base}`], "ignore");
      return count(r.ok ? r.out : `${r.out}1`);
    },
    baseWorktree: () => {
      let worktree = "";
      for (const line of git(main, ["worktree", "list", "--porcelain"], "ignore").out.split("\n")) {
        if (line.startsWith("worktree ")) worktree = line.slice(9);
        if (line === `branch refs/heads/${base}`) return worktree;
      }
      return "";
    },
    moveRef: () => git(main, ["branch", "-f", base, trunk]).ok,
    clean: (worktree) =>
      git(worktree, ["status", "--porcelain", "--untracked-files=no"], "ignore").out === "",
    mergeFf: (worktree) => git(worktree, ["merge", "--ff-only", "--quiet", trunk], "ignore").ok,
  };
}

/** The forward of a behind base, its line said. */
export function forward(a: Asked) {
  const line = newRules().forwardBase(forwardFacts(a));
  if (line) say(line);
}

/** What every kind's last refusals read. */
export function lastFacts(a: Asked): LastFacts {
  const { main = "", trunk = "", topic = "", plans = "" } = a;
  return {
    kind: a.kind ?? "",
    topic,
    loops: a.loops ?? "",
    hasStackUp: !!a["stack-hook"],
    planning: !!a.planning,
    exists: (path) => existsSync(path),
    refThere: (ref) => git(main, ["rev-parse", "--verify", "--quiet", ref]).ok,
    branchThere: (branch) => git(main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok,
    inRepo: (base) =>
      [`origin/${trunk}`, base].some((ref) =>
        (["plan", "prd"] as const).some(
          (kind) => git(main, ["cat-file", "-e", `${ref}:${planFile(plans, topic, kind)}`], "ignore").ok,
        ),
      ),
    say,
  };
}

/** The facts of newFirst for what the script was asked: REST, the words after the topic. */
export function firstFacts(a: Asked, rest: string[], env: NodeJS.ProcessEnv): NewFirstFacts {
  return {
    ...lastFacts(a),
    rest,
    restart: !!a.restart,
    continuing: !!a.continue,
    base: a.base ?? "",
    stack: a.stack ?? "",
    trunk: a.trunk ?? "",
    prefixes: prefixesOf(a),
    prdCmd: a["prd-cmd"] ?? "",
    crossHome: env.RISA_CROSS_HOME ?? "",
    prds: () => ({
      count: newRules().prdsHeld(
        count(a["prd-count"] ?? ""),
        idleDownTopics(sessionsDirFor(a.main ?? "", env), a.loops ?? ""),
      ),
      max: newRules().prdCap(a["max-prds"] ?? ""),
      from: a["max-from"] ?? "",
    }),
    enabled: () => node(SLICE_FRONT, ["enabled"]).code === 0,
  };
}

export const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const canRead = (path: string) => {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    // fallback: the shell's `-r` said no the same way
    return false;
  }
};

/** The facts of newSlice: the start's read is in the folder --sr names. */
export function sliceFacts(a: Asked, env: NodeJS.ProcessEnv): SliceFacts {
  const { main = "", topic = "", n = "", sr = "" } = a;
  const planPath = a["plan-file"] ?? "";
  return {
    ...lastFacts(a),
    n,
    restart: !!a.restart,
    continuing: !!a.continue,
    redo: a.redo ?? "",
    base: a.base ?? "",
    stack: a.stack ?? "",
    planFile: planPath,
    trunk: a.trunk ?? "",
    prefixes: prefixesOf(a),
    planName: planFile(a.plans ?? "", topic, "plan"),
    project: a.project ?? "",
    self: a.self ?? "",
    rows: () => isFile(join(sr, "rows.json")),
    replan: () => {
      const rows = readFileSync(join(sr, "rows.json"));
      const r = spawnSync("node", [CLOSE_VERDICT, "replan-close", topic], {
        input: rows,
        encoding: "utf8",
        stdio: ["pipe", "ignore", "pipe"],
      });
      return { code: codeOf(r), said: captured(r.stderr ?? "") };
    },
    forward: () => forward({ ...a, "base-opt": a.base }),
    readable: () => canRead(planPath),
    fileText: () => captured(readFileSync(planPath, "utf8")),
    repoText: (ref) => git(main, ["show", ref], "ignore").out,
    storeText: () => (isFile(join(sr, "plan.md")) ? captured(readFileSync(join(sr, "plan.md"), "utf8")) : ""),
    probe: (text) =>
      node(PROBE, [main, topic, n, "--allow", a.allow ?? "", ...(text === null ? [] : ["--fields"])], {
        input: `${text ?? ""}\n`,
        env: { ...env, RISA_USAGE_DIR: env.RISA_USAGE_DIR || (a.usage ?? "") },
      }),
  };
}

/**
 * A side's start, for the slice whose plan names REPO: the side's main checkout, its config and its topic
 * (landing/cross.ts, which says its own refusals), whether its topic's worktree is still to make, and what of
 * this start's words it is handed. One `key=value` line each for the script.
 */
export function sideOf(a: Asked, repo: string): string[] {
  const { project = "", topic = "" } = a;
  const side = node(CROSS, ["project", repo]);
  if (side.code !== 0) throw new Ended(1);
  const sideMain = fact("main", side.out);
  const names = node(CROSS, ["names", project, topic, "--main", sideMain]);
  if (names.code !== 0) throw new Ended(1);
  const start = newRules().sideStart({ slot: a.slot ?? "", stack: a.stack ?? "", redo: a.redo ?? "" });
  return [
    `side_main=${sideMain}`,
    `side_config=${fact("config", side.out)}`,
    `side_topic=${fact("topic", names.out)}`,
    ...(existsSync(fact("worktree", names.out)) ? [] : ["side_prd=1"]),
    ...start.opts.map((o) => `side_opt=${o}`),
    ...start.redo.map((o) => `side_redo=${o}`),
  ];
}

/** How long one git call may wait for origin, as the dispatcher's own checkout check has it (fleet/ready.ts). */
const ORIGIN_MS = 60_000;

/** BRANCH fetched from MAIN's origin in MS: true, false when there is no origin or it has none, or why that can't be told. */
export function fetchBranch(
  main: string,
  branch: string,
  ms: number = ORIGIN_MS,
): boolean | { unread: string } {
  const ask = (args: string[]) =>
    spawnSync("git", ["-C", main, ...args], { encoding: "utf8", timeout: ORIGIN_MS, killSignal: "SIGKILL" });
  const failed = (r: ReturnType<typeof ask>) => ({
    unread: r.stderr?.trim().split("\n")[0] || r.error?.message || `git ended with ${r.status}`,
  });
  const killed = (r: ReturnType<typeof ask>) => ({
    unread:
      (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
        ? `no answer in ${ORIGIN_MS / 1000} s`
        : `git was ended by ${r.signal}`,
  });
  // git remote exits 2 for a remote that isn't there.
  const url = ask(["remote", "get-url", "origin"]);
  if (url.status === 2) return false;
  if (url.signal) return killed(url);
  if (url.status !== 0) return failed(url);
  const ref = `refs/remotes/origin/${branch}`;
  const spec = `+refs/heads/${branch}:${ref}`;
  const began = Date.now();
  const [cmd, words] = endable(["-C", main, "fetch", "--quiet", "origin", spec]);
  const got = spawnSync(cmd, words, { encoding: "utf8", timeout: ms });
  if (got.status === 0) return true;
  if ((got.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    clearLocks(got, { dir: join(main, ".git"), ref, began });
    // Each try starts the fetch over, so one that is only slow never gets there by trying again (RISA-5586).
    const byHand = `git -C ${sh(main)} fetch origin ${sh(spec)}`;
    return {
      unread: `its fetch took over ${ms / 1000} s; where origin answers, but slowly, let this end first: ${byHand}`,
    };
  }
  if (got.signal) return killed(got);
  // git ends a fetch alike for a branch that isn't there and an origin that isn't: ls-remote exits 2 for the first.
  const heads = ask(["ls-remote", "--exit-code", "origin", `refs/heads/${branch}`]);
  if (heads.status === 2) return false;
  if (heads.signal) return killed(heads);
  return failed(heads.status === 0 ? got : heads);
}

/** What adding the worktree reads and does. */
export function addFacts(a: Asked): AddFacts {
  const { main = "", branch = "", base = "" } = a;
  return {
    kind: a.kind ?? "",
    dir: a.dir ?? "",
    branch,
    base,
    detached: !!a.detached,
    planFile: a["plan-file"] ?? "",
    branchExists: () => git(main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok,
    onOrigin() {
      const got = fetchBranch(main, branch);
      if (got !== true) return got;
      // A finished topic's leftover (all of it in the base already) is no work to go on from: cut from the base.
      // A rotation making a live topic's lost worktree again (RISA_NEW_AGAIN, sessions/rotate.sh) takes origin's
      // tip whatever the trunk holds.
      return process.env.RISA_NEW_AGAIN === "1" || !leftover(main, `refs/remotes/origin/${branch}`, base);
    },
    ahead: () => count(mustGit(main, ["rev-list", "--count", `${base}..${branch}`])),
    behind: () => count(mustGit(main, ["rev-list", "--count", `${branch}..${base}`])),
    moveBranch: () =>
      spawnSync("git", ["-C", main, "branch", "-f", branch, base], { stdio: "inherit" }).status === 0,
    forward: () => forward(a),
    say,
  };
}

/** git's adding of the worktree, its own words passed on; a failure ends the front with its exit. */
export function addWorktree(main: string, args: string[]) {
  const r = spawnSync("git", ["-C", main, "worktree", "add", ...args], { stdio: "inherit" });
  if (r.status !== 0) throw new Ended(codeOf(r));
}
