// rm-first.ts: what build's rmFirst (build/rm-rules.ts) reads and does for commands/rm.sh's first refusals, each
// handed as a function so it runs when the rule gets to it, as the script ran it: git's answers about the
// worktree, its session record's mark, its plan copy's state, the folders beside it, and who called. Its two
// acts are git's: the repair of a lost .git link, and the files a cut-off removal deleted put back.
//
// A git read whose failure ended the script (it ran under `set -e`) ends the checks the same way: git's own
// words on stderr and its exit (Ended), nothing removed.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { FirstFacts, Prefixes } from "../build/door.ts";
import { toolCmd } from "../config/config.ts";
import { parentOf } from "./inventory-facts.ts";
import { type Asked, Ended, captured, git, merged } from "./rm-read.ts";

/** Sessions' door, loaded for a hotfix's own removal alone. */
const sessions = (): typeof import("../sessions/door.ts") =>
  createRequire(import.meta.url)("../sessions/door.ts");

const LOOPS = join(import.meta.dirname, "..");

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** git's answer in DIR, as bytes; a failure ends the checks with git's words and exit. */
function mustGit(dir: string, args: string[], input?: Uint8Array): Uint8Array {
  const r = spawnSync("git", ["-C", dir, ...args], {
    input,
    stdio: [input ? "pipe" : "ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Ended(r.status ?? 1);
  return r.stdout;
}

/** git's answer in DIR with its own words left on stderr, "" when it fails: a read the script made inside a test, which never ended it. */
function saidGit(dir: string, args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return captured(r.stdout ?? "");
}

/** PATH's real path, "" when it can't be entered. */
export function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // fallback: the shell's `cd … && pwd -P` gave nothing either
    return "";
  }
}

/** A program of this release, as the script started it: its stdout and whether it ended well. STDERR: "inherit" where the script left it be. */
function node(
  file: string,
  args: string[],
  at: { env: NodeJS.ProcessEnv; cwd?: string; stderr?: "inherit" | "ignore" },
) {
  const r = spawnSync(process.execPath, [join(LOOPS, file), ...args], {
    env: at.env,
    cwd: at.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", at.stderr ?? "ignore"],
  });
  return { ok: r.status === 0, out: captured(r.stdout ?? "") };
}

/**
 * The folders under LOOPS whose names start with PREFIX, in the shell's own order (its glob's), each with the
 * branch it is on, read when asked. With none the glob's own text comes back, as it did in the script's loop.
 */
export function siblingsOf(loops: string, prefix = ""): { name: string; branch: string }[] {
  const listed = spawnSync(
    "bash",
    ["-c", 'for d in "$1/$2"*/; do printf "%s\\0" "$d"; done', "rm", loops, prefix],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  // A list that wasn't read is no empty list: a slice's worktree would go unseen, and its topic's with it.
  if (listed.error || listed.status !== 0) {
    console.error(
      `rm: couldn't list the folders in ${loops} (${listed.error?.message ?? `bash ended with ${listed.status ?? listed.signal}`})`,
    );
    throw new Ended(1);
  }
  return listed.stdout
    .split("\0")
    .filter(Boolean)
    .map((d: string) => ({
      name: basename(d),
      get branch() {
        return git(d, "branch", "--show-current") ?? "";
      },
    }));
}

/**
 * The calling shell's live session record, as `sessions.ts caller` prints it (name, kind, pid, topic by tabs); null
 * when it has none. A hotfix's says too whether the user talks to it, by who started it.
 */
function callerOf(env: NodeJS.ProcessEnv, cwd: string | undefined, folder: string) {
  const said = node("sessions/sessions.ts", ["caller"], { env, cwd });
  if (!said.ok || !said.out) return null;
  // The shell's `read` on tabs: the first line, runs of tabs as one, none at its ends.
  const [name = "", kind = "", pid = ""] = (said.out.split("\n")[0] ?? "")
    .replace(/^\t+|\t+$/g, "")
    .split(/\t+/);
  if (kind !== "hotfix") return { name, pid };
  const { readRecord, userFacing } = sessions();
  const by = readRecord(env.RISA_SESSIONS_DIR || folder, name)?.by as string | undefined;
  return { name, pid, attended: userFacing({ name, kind, by }) };
}

/** What the script handed in for the first refusals. */
export type FirstAsked = {
  asked: Asked;
  prefixes: Prefixes;
  /** the environment the script ran in, before the backlog's config was chosen */
  env: NodeJS.ProcessEnv;
  /** the folder the script was called from, "" when it has none */
  here: string;
  /** `plans status` of a topic's pulled copy: the backlog's, on its own config */
  planStatus: (topic: string) => string;
};

/** The facts of rmFirst for the worktree ASKED names. */
export function firstFacts({ asked: a, prefixes, env, here, planStatus }: FirstAsked): FirstFacts {
  const { main = "", dir = "", name = "", trunk = "", sessions: folder = "", loops = "" } = a;
  const status = ["status", "--porcelain", "--untracked-files=normal"];
  const cwd = here || undefined;
  const records = { ...env, RISA_SESSIONS_DIR: folder };
  return {
    name,
    dir,
    main,
    // The one rule of a branch's parent (the config's, as lib.sh's parent_of), on the trunk rm.sh runs with.
    parentOf: (branch) => parentOf(branch, trunk),
    prefixes,
    prdCmd: toolCmd.prd,
    backlogCmd: toolCmd.backlog,
    force: !!a.force,
    keep: !!a.keep,
    registry: !!a.registry,
    replan: !!a.replan,
    planning: !!a.planning,
    hub: env.RISA_RM_HUB ?? "",
    here,
    dirExists: statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false,
    gitLink: () => existsSync(join(dir, ".git")),
    listed: () =>
      captured(text(mustGit(main, ["worktree", "list", "--porcelain"])))
        .split("\n")
        .includes(`worktree ${realOf(dir)}`),
    repair: () => void spawnSync("git", ["-C", main, "worktree", "repair"], { stdio: "ignore" }),
    branchHere: () => captured(text(mustGit(dir, ["branch", "--show-current"]))),
    prdBranch: () =>
      git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${prefixes.prd}${name}`) !== null,
    changes: () => captured(text(mustGit(dir, status))),
    removing: (record) =>
      node("sessions/sessions.ts", ["get", record, "removing"], { env: records, cwd, stderr: "inherit" })
        .out !== "",
    restore: () =>
      void mustGit(dir, ["checkout-index", "-z", "--stdin"], mustGit(dir, ["ls-files", "-z", "--deleted"])),
    say: (line) => console.log(line),
    merged: (branch, parent) => merged(main, branch, parent),
    planStatus,
    dirty: () => saidGit(dir, status),
    siblings: () => siblingsOf(loops),
    realDir: () => {
      const real = realOf(dir);
      if (!real) {
        console.error(`rm: ${dir} can't be entered`);
        throw new Ended(1);
      }
      return real;
    },
    caller: () => callerOf(env, cwd, folder),
    ancestor: () => node("sessions/sessions.ts", ["ancestor"], { env, cwd }).ok,
  };
}
