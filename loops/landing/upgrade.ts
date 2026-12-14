// `risa upgrade <version>` (RISA-1676, RISA-1675): move a project to a Risa release with
// one command. The steps, in order (upgradeSteps): `clean` (the main checkout has no
// changes, is on its trunk and that trunk is level with origin, or ahead of it by the trunk
// backlog's files alone, which ride into the landing), `install` (`risa install <v>`, steps included;
// exit 75, a busy machine whose link waits, goes on: the release is installed), `worktree`
// (`<hotfix prefix>risa-pin-<v>` in `<main>/.loops/hotfix-risa-pin-<v>`, where land looks),
// `pin` (`risa pin <v>` run in the worktree: its one origin read and runner), `setup` (the config's
// `commands.install` in the worktree, the command a slice worktree's start runs (new.sh
// run_project install), so the gitignored setup it makes, `.risa-types` say, is there for the
// hook and for land's check, which runs in this worktree (RISA-3914); none set passes),
// `postUpgrade` (the config's `hooks.postUpgrade` in the worktree), both with hookEnv's env plus
// RISA_UPGRADE_VERSION, run as an install step runs: `bash -c` under
// runInstallSteps' 10-minute group-kill supervisor (RISA-3368), a failure carrying what it printed (RISA-3376); `commit`
// (`build(tooling): pin Risa to v<x>`), `land` (`risa land <branch> --local -m <subject>` from
// the main checkout, never --force) and `message` (one `risa message <peer> …` per peer, never
// the project's own mailbox (RISA-3905); a failed send is a `warning=` line, never a failure).
//
//   risa upgrade <version>   prints `upgrade=v<x> landed` (exit 0), or `upgrade=failed step=<name>`
//                            and the step's output (exit 1); a refusal at `clean` or `worktree`
//                            (nothing done, nothing removed) exits 2
//
// Every command goes through the injected `run` (git, risa) or `hookSpawn` (the hook), so no
// test reaches a network or a real project.
//
// Rollback (RISA-1677): the landing is the commit point. A failure before it (and a refusal
// at `worktree`) undoes what rollbackPlan lists: the worktree and branch this run made
// (the pin and lockfile changed only there), and, when the install moved the link, the
// link back to the release it ran before (link-check.mjs relinkTo, through install's busy
// check: a busy machine waits, retried every minute up to 30 minutes, then left and said
// so), the autostart job reinstalled from that release. The dispatcher follows the link
// back itself (dispatch/base.ts followsLink); tenders and coordinators started on the new
// release stay on it until they next cycle. Then `risa report "risa upgrade v<x> failed at
// <step>" --evidence <its output>`. A failed peer message is reported, never rolled back.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { backlogFiles } from "../../backlog/amend.mjs";
import { checkoutRoot, configIn, getValue, isVersion, loadConfig, storeNameOf } from "../config/config.mjs";
import { peersOf } from "../fleet/peers.mjs";
import { isMain } from "../shared/is-main.mjs";
import { hookEnv, runInstallSteps, STEP_TIMEOUT_MS, type StepSpawn, stepSpawn } from "./install-hooks.ts";
import { BUSY_EXIT, reinstallAutostart } from "./install.mjs";
import { binLink, linkedVersion, relinkTo, releasesDir } from "./link-check.mjs";
import { installBusy } from "./machine-busy.mjs";

type Env = Record<string, string | undefined>;

/** What a command's run returned: whether it passed, its exit code and its output. */
export type StepRun = { ok: boolean; code: number | null; out: string };

/** Runs CMD with ARGS in CWD (ENV when given). */
export type UpgradeRun = (cmd: string, args: string[], opts: { cwd: string; env?: Env }) => StepRun;

export type UpgradeStep =
  "clean" | "install" | "worktree" | "pin" | "setup" | "postUpgrade" | "commit" | "land" | "message";

/** The steps, in order. Pure. */
export const upgradeSteps = (_version: string): UpgradeStep[] => [
  "clean",
  "install",
  "worktree",
  "pin",
  "setup",
  "postUpgrade",
  "commit",
  "land",
  "message",
];

/** What a run did that a rollback may undo: the worktree it made, the link's release before and after the install. */
export type UpgradeState = {
  made: { branch: string; folder: string } | null;
  linkedBefore: string | null;
  linkedAfter: string | null;
};

/** One undo: remove the worktree and delete its branch, or point the link back at a release. */
export type Undo =
  { act: "removeWorktree"; branch: string; folder: string } | { act: "relink"; version: string };

/**
 * What a failure at FAILED undoes, in order. Pure. Nothing at `clean` (nothing done) or
 * after `land` (the commit point); else the worktree and branch this run made, then the
 * link back to the release it ran before, when the install moved it.
 */
export function rollbackPlan(failed: UpgradeStep, state: UpgradeState): Undo[] {
  const steps = upgradeSteps("");
  if (failed === "clean" || steps.indexOf(failed) > steps.indexOf("land")) return [];
  const undo: Undo[] = [];
  if (state.made) undo.push({ act: "removeWorktree", ...state.made });
  if (state.linkedBefore && state.linkedAfter !== state.linkedBefore)
    undo.push({ act: "relink", version: state.linkedBefore });
  return undo;
}

/** How often a busy machine's relink is tried again, and how long it waits in all. */
export const BUSY_RETRY_MS = 60_000;
export const BUSY_WAIT_MS = 30 * 60_000;

/** The commit's subject (and the landing's). */
export const upgradeSubject = (version: string) => `build(tooling): pin Risa to v${version}`;

/** A version without its leading `v`. */
const bare = (v: string) =>
  String(v ?? "")
    .trim()
    .replace(/^v/, "");

/**
 * Upgrade the project whose main checkout is CWD to VERSION (see the header). Resolves to
 * the exit code. OUT prints a line. BUSY (install's installBusy), SLEEP
 * and AUTOSTART (install.mjs reinstallAutostart) serve the rollback's relink. HOOKSPAWN
 * (install-hooks' stepSpawn) runs the setup step and the postUpgrade hook.
 */
export async function upgrade({
  cwd,
  version,
  env,
  run,
  peers = peersOf,
  out = (l) => console.log(l),
  err = (l) => console.error(l),
  busy = installBusy,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  autostart = (folder, e) => reinstallAutostart(folder, { env: e }),
  hookSpawn = stepSpawn,
}: {
  cwd: string;
  version: string;
  env: Env;
  run: UpgradeRun;
  /** The peers to tell (peersOf). */
  peers?: (cwd: string, env: Env, warn: (line: string) => void) => { name: string }[];
  out?: (line: string) => void;
  err?: (line: string) => void;
  busy?: (env: Env) => string | null;
  sleep?: (ms: number) => Promise<unknown>;
  autostart?: (folder: string, env: Env) => Promise<string>;
  hookSpawn?: StepSpawn;
}): Promise<number> {
  const v = bare(version);
  if (!isVersion(v)) {
    err("usage: risa upgrade <version>");
    return 2;
  }
  const refuse = (why: string) => {
    err(`risa upgrade: ${why}`);
    return 2;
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
  const link = binLink(env);
  const state: UpgradeState = { made: null, linkedBefore: null, linkedAfter: null };

  /** Undo what rollbackPlan lists for STEP; the lines it printed. */
  const rollback = async (step: UpgradeStep) => {
    const said: string[] = [];
    const say = (l: string) => {
      said.push(l);
      out(l);
    };
    for (const undo of rollbackPlan(step, state)) {
      if (undo.act === "removeWorktree") {
        const rm = git(["worktree", "remove", "--force", undo.folder]);
        say(rm.ok ? `rollback=removed ${undo.folder}` : `rollback=left ${undo.folder}: ${rm.out.trim()}`);
        const del = git(["branch", "-D", undo.branch]);
        say(del.ok ? `rollback=deleted ${undo.branch}` : `rollback=left ${undo.branch}: ${del.out.trim()}`);
        continue;
      }
      if (!link) continue;
      const dir = join(releasesDir(env), `v${undo.version}`);
      let waited = 0;
      let r = relinkTo(link, dir, env, { before: () => busy(env) });
      while (r.waits && waited < BUSY_WAIT_MS) {
        say(`rollback=waits ${r.waits}`);
        await sleep(BUSY_RETRY_MS);
        waited += BUSY_RETRY_MS;
        r = relinkTo(link, dir, env, { before: () => busy(env) });
      }
      say(
        r.waits
          ? `rollback=left the link after ${BUSY_WAIT_MS / 60_000} minutes: ${r.waits}`
          : `rollback=${r.line}`,
      );
      if (r.relinked) say(await autostart(dir, env));
    }
    return said;
  };

  /** Roll STEP's failure back, report it, print the failure; CODE is the exit code. */
  const fail = async (step: UpgradeStep, text: string, code = 1) => {
    out(`upgrade=failed step=${step}`);
    if (text.trim()) out(text.trimEnd());
    const said = await rollback(step);
    report(step, [text.trimEnd(), ...said].filter(Boolean).join("\n"));
    return code;
  };

  /** `risa report` of a failure at STEP; a report that can't be sent is a warning. */
  const report = (step: UpgradeStep, evidence: string) => {
    const r = run(
      "risa",
      ["report", `risa upgrade v${v} failed at ${step}`, "--evidence", evidence || "(no output)"],
      {
        cwd,
        env,
      },
    );
    if (!r.ok) out(`warning=report failed: ${r.out.trim().split("\n")[0] ?? ""}`);
  };

  for (const step of upgradeSteps(v)) {
    if (step === "clean") {
      const status = git(["status", "--porcelain"]);
      if (!status.ok) return refuse(`git status failed: ${status.out.trim()}`);
      if (status.out.trim()) return refuse("the main checkout has changes: commit or put them aside");
      // Off trunk, the run would get through install, worktree, pin and commit before land refuses (RISA-3369).
      const head = git(["symbolic-ref", "--short", "-q", "HEAD"]);
      const current = head.ok ? head.out.trim() : "";
      if (!current) return refuse(`the main checkout's HEAD is detached: check out ${trunk} first`);
      if (current !== trunk)
        return refuse(`the main checkout is on ${current}, not ${trunk}: check out ${trunk} first`);
      const fetch = git(["fetch", "origin"]);
      if (!fetch.ok) return refuse(`git fetch failed: ${fetch.out.trim()}`);
      const behind = git(["rev-list", "--count", `${trunk}..origin/${trunk}`]);
      if (!behind.ok || behind.out.trim() !== "0")
        return refuse(`${trunk} is behind origin (or can't be compared): sync it first`);
      // Unpushed commits would ride into the pin's landing: only the trunk backlog's own
      // (an agent-started pin hotfix's urgent item, filed as a local commit) may (RISA-3711).
      const ahead = git(["rev-list", "--count", `origin/${trunk}..${trunk}`]);
      if (!ahead.ok) return refuse(`${trunk} can't be compared with origin: ${ahead.out.trim()}`);
      const aheadBy = `${trunk} is ${ahead.out.trim()} commit(s) ahead of origin: push or drop them first`;
      if (ahead.out.trim() !== "0") {
        const diff = git(["diff", "--name-only", `origin/${trunk}..${trunk}`]);
        if (!diff.ok) return refuse(`${trunk} can't be compared with origin: ${diff.out.trim()}`);
        const paths = diff.out.split("\n").filter(Boolean);
        const data = backlogFiles(config);
        if (!paths.length || !paths.every((p) => data.includes(p))) return refuse(aheadBy);
      }
    } else if (step === "install") {
      state.linkedBefore = link ? linkedVersion(link) : null;
      const r = run("risa", ["install", v], { cwd, env });
      state.linkedAfter = link ? linkedVersion(link) : null;
      if (r.code === BUSY_EXIT) out(`install=busy v${v} installed, the link waits`);
      else if (!r.ok) return fail(step, r.out);
    } else if (step === "worktree") {
      // A refusal here made nothing: only the link goes back.
      const refused = (why: string) => {
        refuse(why);
        return fail(step, why, 2);
      };
      if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok)
        return refused(`the branch ${branch} is already there: nothing changed`);
      if (git(["worktree", "list", "--porcelain"]).out.split("\n").includes(`worktree ${folder}`))
        return refused(`${folder} is already a worktree: nothing changed`);
      if (existsSync(folder)) return refused(`${folder} is already there: nothing removed`);
      const r = git(["worktree", "add", "-b", branch, folder, trunk]);
      if (!r.ok) return fail(step, r.out);
      state.made = { branch, folder };
    } else if (step === "pin") {
      const r = run("risa", ["pin", v], { cwd: folder, env });
      if (!r.ok) return fail(step, r.out);
    } else if (step === "setup" || step === "postUpgrade") {
      // setup reads commands.install as lib.sh's run_project does (getValue: config_get's key).
      const command =
        step === "setup" ? getValue(config, "commands.install").value : config.hooks?.postUpgrade;
      if (typeof command !== "string" || !command.trim()) continue;
      // The step's output streams to stderr and its tail is kept for the failure (RISA-3376); its
      // one line says how it ended (`failed (timeout)` past 10 minutes).
      let printed = "";
      const [line = ""] = runInstallSteps([{ where: step, cwd: folder, command }], {
        env: hookEnv(env, { RISA_UPGRADE_VERSION: v }),
        spawn: (cmd, args, opts) => {
          const r = hookSpawn(cmd, args, opts);
          printed = r.output?.trimEnd() ?? "";
          return r;
        },
      });
      if (line === `hook=${step} ok`) continue;
      const why = line.endsWith("(timeout)")
        ? `${line}\nthe ${step === "setup" ? "install" : "hook"} timed out after ${STEP_TIMEOUT_MS / 60_000} minutes and was stopped`
        : line;
      return fail(step, [printed, why].filter(Boolean).join("\n"));
    } else if (step === "commit") {
      const add = git(["add", "-A"], folder);
      if (!add.ok) return fail(step, add.out);
      const r = git(["commit", "-q", "-m", subject], folder);
      if (!r.ok) return fail(step, r.out);
    } else if (step === "land") {
      const r = run("risa", ["land", branch, "--local", "-m", subject], { cwd, env });
      if (!r.ok) return fail(step, r.out);
    } else {
      // The landing is the commit point: a send's failure is a warning and a report, no rollback.
      const failed: string[] = [];
      const self = new Set([config.name, storeNameOf(config)]);
      for (const peer of peers(cwd, env, err).filter((p) => !self.has(p.name))) {
        const text = `${config.name} now pins v${v}`;
        const r = run("risa", ["message", peer.name, text], { cwd, env });
        if (r.ok) continue;
        out(`warning=message to ${peer.name} failed: ${r.out.trim().split("\n")[0] ?? ""}`);
        failed.push(`${peer.name}: ${r.out.trim()}`);
      }
      if (failed.length) report(step, failed.join("\n"));
    }
  }
  out(`upgrade=v${v} landed`);
  return 0;
}

/**
 * The step's result from what its child did: TEXT (stdout and stderr as they came), its exit
 * CODE, the SIGNAL that killed it, the ERROR its spawn failed with. A spawn error or a signal
 * goes into `out` after the text, never in place of it. Pure.
 */
export function stepResult({
  text,
  code,
  signal,
  error,
}: {
  text: string;
  code: number | null;
  signal: string | null;
  error: string | null;
}): StepRun {
  const why = [error && `spawn failed: ${error}`, signal && `killed by ${signal}`].filter(Boolean);
  const out = why.length ? [text.trimEnd(), ...why].filter(Boolean).join("\n") : text;
  return { ok: !error && !signal && code === 0, code, out };
}

// The runner's middle process: spawns the command, streams its stdout and stderr to its own
// (the terminal's) as they come while keeping the text, and writes what happened to fd 3.
const STREAM = `
const { spawn } = require("node:child_process");
const { writeSync } = require("node:fs");
const [cmd, ...args] = JSON.parse(process.argv[1]);
let text = "";
let sent = false;
const done = (r) => {
  if (sent) return;
  sent = true;
  writeSync(3, JSON.stringify({ text, ...r }));
};
const child = spawn(cmd, args, { stdio: ["inherit", "pipe", "pipe"] });
for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  from.setEncoding("utf8");
  from.on("data", (s) => { text += s; to.write(s); });
}
child.on("error", (e) => done({ code: null, signal: null, error: e.message }));
child.on("close", (code, signal) => done({ code, signal, error: null }));
`;

/**
 * Upgrade's runner (RISA-3367): the command's output streams to the terminal as it comes and
 * is kept for the step's `out`, with no cap that can kill it; a failed spawn (not found, a
 * signal) says why in `out` beside whatever stderr said.
 */
export const upgradeRun: UpgradeRun = (cmd, args, { cwd, env }) => {
  const r = spawnSync(process.execPath, ["-e", STREAM, JSON.stringify([cmd, ...args])], {
    cwd,
    env: env as NodeJS.ProcessEnv | undefined,
    stdio: ["inherit", "inherit", "inherit", "pipe"],
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  try {
    return stepResult(JSON.parse(String(r.output?.[3] ?? "")));
  } catch {
    // The middle process itself failed: its own spawn error, signal or exit says why.
    return stepResult({
      text: "",
      code: r.status,
      signal: r.signal,
      error: r.error ? r.error.message : r.status === 0 ? null : `${cmd} runner exited ${r.status}`,
    });
  }
};

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0]?.startsWith("-")) {
    console.error("usage: risa upgrade <version>");
    process.exit(2);
  }
  process.exit(
    await upgrade({
      cwd: checkoutRoot(process.cwd()) ?? process.cwd(),
      version: args[0] ?? "",
      env: process.env,
      run: upgradeRun,
    }),
  );
}
