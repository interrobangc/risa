// `risa upgrade <version>` (RISA-1676, RISA-1675): move a project to a Risa release with
// one command. The steps, in order (upgradeSteps): `clean` (the main checkout has no
// changes and its trunk isn't behind origin), `install` (`risa install <v>`, steps included;
// exit 75, a busy machine whose link waits, goes on: the release is installed), `worktree`
// (`<hotfix prefix>risa-pin-<v>` in `<main>/.loops/hotfix-risa-pin-<v>`, where land looks),
// `pin` (`risa pin`'s pinWrite there), `postUpgrade` (the config's `hooks.postUpgrade` in the
// worktree, hookEnv's env plus RISA_UPGRADE_VERSION; none set passes), `commit`
// (`build(tooling): pin Risa to v<x>`), `land` (`risa land <branch> --local -m <subject>` from
// the main checkout, never --force) and `message` (one `risa message <peer> …` per peer; a
// failed send is a `warning=` line, never a failure).
//
//   risa upgrade <version>   prints `upgrade=v<x> landed` (exit 0), or `upgrade=failed step=<name>`
//                            and the step's output (exit 1); a refusal at `clean` or `worktree`
//                            (nothing done, nothing removed) exits 2
//
// Every command goes through the injected `run` (git, risa, the hook), and the pin through
// `pin`, so no test reaches a network or a real project. Rollback is a later slice.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutRoot, configIn, isVersion, loadConfig } from "../config.mjs";
import { peersOf } from "../peers.mjs";
import { isMain } from "../shared/is-main.mjs";
import { hookEnv } from "./install-hooks.ts";
import { BUSY_EXIT } from "./install.mjs";
import { pinWrite } from "./pin-write.ts";

type Env = Record<string, string | undefined>;

/** What a command's run returned: whether it passed, its exit code and its output. */
export type StepRun = { ok: boolean; code: number | null; out: string };

/** Runs CMD with ARGS in CWD (ENV when given). */
export type UpgradeRun = (cmd: string, args: string[], opts: { cwd: string; env?: Env }) => StepRun;

/** Moves CWD's pins to VERSION (pinWrite): ok, or the refusal's lines. */
export type UpgradePin = (cwd: string, version: string) => { ok: boolean; out: string };

export type UpgradeStep =
  "clean" | "install" | "worktree" | "pin" | "postUpgrade" | "commit" | "land" | "message";

/** The steps, in order. Pure. */
export const upgradeSteps = (_version: string): UpgradeStep[] => [
  "clean",
  "install",
  "worktree",
  "pin",
  "postUpgrade",
  "commit",
  "land",
  "message",
];

/** The commit's subject (and the landing's). */
export const upgradeSubject = (version: string) => `build(tooling): pin Risa to v${version}`;

/** A version without its leading `v`. */
const bare = (v: string) =>
  String(v ?? "")
    .trim()
    .replace(/^v/, "");

/**
 * Upgrade the project whose main checkout is CWD to VERSION (see the header). Returns the
 * exit code. OUT prints a line; PIN defaults to pinWrite.
 */
export function upgrade({
  cwd,
  version,
  env,
  run,
  pin,
  peers = peersOf,
  out = (l) => console.log(l),
  err = (l) => console.error(l),
}: {
  cwd: string;
  version: string;
  env: Env;
  run: UpgradeRun;
  pin: UpgradePin;
  /** The peers to tell (peersOf). */
  peers?: (cwd: string, env: Env, warn: (line: string) => void) => { name: string }[];
  out?: (line: string) => void;
  err?: (line: string) => void;
}): number {
  const v = bare(version);
  if (!isVersion(v)) {
    err("usage: risa upgrade <version>");
    return 2;
  }
  const refuse = (why: string) => {
    err(`risa upgrade: ${why}`);
    return 2;
  };
  const fail = (step: UpgradeStep, text: string) => {
    out(`upgrade=failed step=${step}`);
    if (text.trim()) out(text.trimEnd());
    return 1;
  };
  let config: Record<string, any>;
  try {
    const file = configIn(cwd);
    if (!file) return refuse(`${cwd} has no project config`);
    config = loadConfig({ path: file, env }).config;
  } catch (e) {
    return refuse((e as { problems?: string[] }).problems?.join("; ") ?? String(e));
  }
  const trunk: string = config.branches.trunk;
  const subject = upgradeSubject(v);
  const branch = `${config.branches.prefixes.hotfix}risa-pin-${v}`;
  const folder = join(cwd, ".loops", `hotfix-risa-pin-${v}`);
  const git = (args: string[], at = cwd) => run("git", args, { cwd: at, env });

  for (const step of upgradeSteps(v)) {
    if (step === "clean") {
      const status = git(["status", "--porcelain"]);
      if (!status.ok) return refuse(`git status failed: ${status.out.trim()}`);
      if (status.out.trim()) return refuse("the main checkout has changes: commit or put them aside");
      const fetch = git(["fetch", "origin"]);
      if (!fetch.ok) return refuse(`git fetch failed: ${fetch.out.trim()}`);
      const behind = git(["rev-list", "--count", `${trunk}..origin/${trunk}`]);
      if (!behind.ok || behind.out.trim() !== "0")
        return refuse(`${trunk} is behind origin (or can't be compared): sync it first`);
    } else if (step === "install") {
      const r = run("risa", ["install", v], { cwd, env });
      if (r.code === BUSY_EXIT) out(`install=busy v${v} installed, the link waits`);
      else if (!r.ok) return fail(step, r.out);
    } else if (step === "worktree") {
      if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok)
        return refuse(`the branch ${branch} is already there: nothing changed`);
      if (git(["worktree", "list", "--porcelain"]).out.split("\n").includes(`worktree ${folder}`))
        return refuse(`${folder} is already a worktree: nothing changed`);
      if (existsSync(folder)) return refuse(`${folder} is already there: nothing removed`);
      const r = git(["worktree", "add", "-b", branch, folder, trunk]);
      if (!r.ok) return fail(step, r.out);
    } else if (step === "pin") {
      const r = pin(folder, v);
      if (!r.ok) return fail(step, r.out);
    } else if (step === "postUpgrade") {
      const command = config.hooks?.postUpgrade;
      if (typeof command !== "string" || !command.trim()) continue;
      const r = run("sh", ["-c", command], {
        cwd: folder,
        env: hookEnv(env, { RISA_UPGRADE_VERSION: v }),
      });
      if (!r.ok) return fail(step, r.out);
    } else if (step === "commit") {
      const add = git(["add", "-A"], folder);
      if (!add.ok) return fail(step, add.out);
      const r = git(["commit", "-q", "-m", subject], folder);
      if (!r.ok) return fail(step, r.out);
    } else if (step === "land") {
      const r = run("risa", ["land", branch, "--local", "-m", subject], { cwd, env });
      if (!r.ok) return fail(step, r.out);
    } else {
      // The landing is the commit point: a send's failure is only a warning.
      for (const peer of peers(cwd, env, err)) {
        const text = `${config.name} now pins v${v}`;
        const r = run("risa", ["message", peer.name, text], { cwd, env });
        if (!r.ok) out(`warning=message to ${peer.name} failed: ${r.out.trim().split("\n")[0] ?? ""}`);
      }
    }
  }
  out(`upgrade=v${v} landed`);
  return 0;
}

/** A command through spawnSync, its output kept. */
const spawnRun: UpgradeRun = (cmd, args, { cwd, env }) => {
  const r = spawnSync(cmd, args, { cwd, env: env as NodeJS.ProcessEnv, encoding: "utf8" });
  return {
    ok: r.status === 0,
    code: r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`,
  };
};

/** pinWrite against the running tool's origin, its lines captured. */
const defaultPin: UpgradePin = (cwd, version) => {
  const tool = join(fileURLToPath(import.meta.url), "..", "..", "..");
  const origin = spawnSync("git", ["-C", tool, "remote", "get-url", "origin"], { encoding: "utf8" });
  const lines: string[] = [];
  const code = pinWrite({
    cwd,
    version,
    origin: origin.status === 0 ? origin.stdout.trim() : null,
    run: (cmd, args, o) => {
      const r = spawnSync(cmd, args, { cwd: o.cwd, encoding: "utf8" });
      return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? String(r.error ?? "") };
    },
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  return { ok: code === 0, out: lines.join("\n") };
};

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0]?.startsWith("-")) {
    console.error("usage: risa upgrade <version>");
    process.exit(2);
  }
  process.exit(
    upgrade({
      cwd: checkoutRoot(process.cwd()) ?? process.cwd(),
      version: args[0] ?? "",
      env: process.env,
      run: spawnRun,
      pin: defaultPin,
    }),
  );
}
