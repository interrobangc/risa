// The dispatcher's base (moved from loops/dispatch.mjs): its constants and cadence
// helpers, the session and helper lines, the main checkout, and code staleness (the
// code hash, the release a launch runs, the link a dispatcher follows). HERE is the
// loops folder and OWN_ROOT the tool's root, computed here once for every file of
// loops/dispatch/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { REOPEN_OPTIONS } from "./dispatch-pick.ts";
import { MACHINE_DIR, type AgentCli } from "../config/machine.ts";
import { pinTarget } from "../landing/pin.ts";
import { describe } from "../roles/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { toolCmd } from "../config/config.ts";
import { scriptLoops } from "../sessions/release-script.ts";
import { recordHelper } from "./push-helpers.ts";
import { adapterFor } from "../providers/door.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { AGENT_CLI_VAR } from "../sessions/agent-cli.ts";

/** The loops folder (this file is one folder deeper, in loops/dispatch/). */
export const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/** How often an idle tick runs `tidy --yes`. */
export const TIDY_EVERY_MS = 3600_000;
/** How often the pickup (`dev-sync`) runs by default, in seconds (RISA_PICKUP_EVERY). */
export const PICKUP_EVERY_S = 300;
/** The longest a pickup may take before the tick gives up on it (a hung fetch). */
export const PICKUP_TIMEOUT_MS = 120_000;
/**
 * The longest any other command a tick runs may take (RISA-1094): past it the command is
 * killed and the call reads as failed, so a hung one ends the tick rather than hold it, and a
 * stop with it, for good. RISA_DISPATCH_RUN_SECS overrides it (the tests' short limit).
 */
export const RUN_TIMEOUT_MS = 120_000;
/** The worktree command's own limit: it installs, and may start and migrate a stack. */
export const SETUP_TIMEOUT_MS = 30 * 60_000;
/** A reopened session live this long has recovered: its reopen count is dropped. */
export const REOPEN_RESET_MS = 30 * 60_000;
/** The one-shot helper that pushes the dispatcher's own asks. */
export const HELPER_SESSION = "dispatch-push";
/** The marker of the home's reports (home.ts). */
export const HOME_SESSION = "dispatch-home";
/** The marker of the report a lifted `--pause --until` files. */
export const HOLD_SESSION = "dispatch-hold";

// ---- the pure parts ----------------------------------------------------------------

/** What a reopen ask's answer means: "reset" (reopen again), "hold", or null (unclear). */
export function answerAction(answer: string | null | undefined) {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (a === REOPEN_OPTIONS[0] || /^(1|reopen|again|yes)\b/.test(a)) return "reset";
  if (a === REOPEN_OPTIONS[1] || /^(2|hold)\b/.test(a)) return "hold";
  return null;
}

/** The unblock pass's period (RISA-1268): landings and drops are minutes apart. */
export const UNBLOCK_EVERY_MS = 10 * 60_000;

/** Whether this tick runs the unblock pass: none yet, or the last UNBLOCK_EVERY_MS ago or more. */
export const unblockDue = (state: { lastUnblock?: number }, now: number) =>
  typeof state.lastUnblock !== "number" || now - state.lastUnblock >= UNBLOCK_EVERY_MS;

/** The pickup's period in ms from RISA_PICKUP_EVERY (seconds), or null when it is off. */
export function pickupEvery(value: string | undefined) {
  if (value === "off") return null;
  const n = Number(value);
  return (value && Number.isFinite(n) && n > 0 ? n : PICKUP_EVERY_S) * 1000;
}

/** Whether this tick runs the pickup: not paused, not off, a period since the last (or none yet). */
export function pickupDue(
  state: { lastPickup?: number },
  now: number,
  { paused, everyMs }: { paused: boolean; everyMs: number | null },
) {
  if (paused || everyMs === null) return false;
  return typeof state.lastPickup !== "number" || now - state.lastPickup >= everyMs;
}

/** Whether this tick runs tidy: nothing else happened, not paused, one hour since the last. */
export function tidyDue(
  state: { lastTidy?: number },
  now: number,
  tick: { action: string; paused: boolean },
) {
  if (tick.action !== "none" || tick.paused) return false;
  return typeof state.lastTidy === "number" && now - state.lastTidy >= TIDY_EVERY_MS;
}

/** A word safe in a shell line as is, else single-quoted. */
export const sh = (s: string) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The command a new managed, run-through session's tab runs; HEADLESS: the tick runs it (--headless).
 * MODEL: the planner's (sessions/planner-model.ts) or the orchestrator's (dispatch/lander-model.ts), else its kind's own (roles/table.ts).
 * AGENT: the role's CLI and model (sessions/agent-cli.ts agentFor). On another program than the
 * default one the line is always headless, `--cli <program>` with the role's model, the prompt rendered with
 * RISA_AGENT_CLI (its section), and `--remote-control` only where the program has it.
 */
export function sessionLine(s: {
  kind: "prd" | "plan";
  topic: string;
  dir: string;
  wrapper: string;
  model?: string;
  headless?: boolean;
  agent?: { cli: AgentCli; model?: string };
}) {
  const name = `${s.kind}-${s.topic}`;
  const program = adapterFor(s.agent);
  const other = program.id === DEFAULT_PROGRAM ? null : program.id;
  const flags = other ? ` --headless --cli ${other}` : s.headless ? " --headless" : "";
  const head = `cd ${sh(s.dir)} && ${sh(s.wrapper)} ${name} --auto --managed${flags} -- `;
  // The prompt script in the wrapper's loops folder: the tool's own, which the project doesn't have.
  const prompt = `${other ? `${AGENT_CLI_VAR}=${other} ` : ""}${sh(join(scriptLoops(s.wrapper), "prompt.sh"))}`;
  const role = s.kind === "plan" ? `plan ${sh(s.topic)}` : `orchestrator ${sh(s.topic)}`;
  const model =
    (other ? s.agent?.model : undefined) ?? s.model ?? describe(s.kind, { when: "open" }).model.claude;
  const remote = program.can.remoteControl ? `--remote-control ${name} ` : "";
  return `${head}${model ? `--model ${sh(model)} ` : ""}${remote}"$(${prompt} ${role} --auto)"`;
}

/** The helper's whole prompt: push LINE, then end. */
export const helperPrompt = (line: string) =>
  fragmentText("helper", wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map([
      ["line", JSON.stringify(line)],
      ["prd", toolCmd.prd],
    ]),
    on: new Set(),
  });

/** What launchHelper runs commands with: dispatch/run.ts's run (passed in: run.ts imports this file). */
type Run = (
  cmd: string,
  args: string[],
  opts?: Record<string, any>,
) => { ok: boolean; code: number | null; out: string; err: string };

/**
 * Starts the push helper (offload-runner-0): a background session of the helper kind,
 * `headless.ts launch dispatch-push helper` (claude --bg) in MAIN, on its own model (roles/table.ts) under its Remote
 * Control name, its prompt pushing LINE. Its account is the helper role's for
 * MAIN, chosen as any launch's; its settings file is under SESSIONS (the records' folder); no
 * record is written: it ends itself once pushed, and its job is kept (push-helpers.ts) for a
 * later tick to remove from Claude Code's list (RISA-3266). BIN: the loops folder it runs from (launchBin's).
 * The one call the steps make; RUN's outcome back.
 */
export function launchHelper({
  main,
  sessions,
  line,
  env,
  run,
  bin = launchBin({ main, env }),
}: {
  main: string;
  sessions: string;
  line: string;
  env: NodeJS.ProcessEnv;
  run: Run;
  bin?: string;
}) {
  const { claude: model } = describe("helper", { when: "open" }).model;
  const words = [
    ...(model ? ["--model", model] : []),
    "--remote-control",
    HELPER_SESSION,
    helperPrompt(line),
  ];
  // BIN may be an older release's: only the options every release takes.
  const launch = ["launch", HELPER_SESSION, "helper", "--display", HELPER_SESSION, "--", ...words];
  const r = run("node", [join(bin, "sessions", "headless.ts"), ...launch], {
    cwd: main,
    env: { ...env, RISA_SESSIONS_DIR: sessions },
  });
  if (r.ok) recordHelper(sessions, r.out);
  return r;
}

// ---- files -----------------------------------------------------------------------

/** The main checkout: the first worktree of the repo this file is in. */
export function mainCheckout(from?: string) {
  // The repo lib.sh found for this command (RISA_MAIN), else the one this file is in.
  if (!from && process.env.RISA_MAIN) return process.env.RISA_MAIN;
  return execFileSync("git", ["-C", from ?? HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");
}

/**
 * Why acting on MAIN is refused, or null: under a test run (ENV.VITEST, or the test home
 * RISA_TEST_HOME a child env built from scratch carries), a main checkout outside the run's
 * temp folder (RISA_TEST_TEMP, else the OS one) is a real checkout, the live fleet's. A
 * fixture's repo is always in it, so a test that strays onto the live fleet fails loudly
 * instead of stopping its dispatcher or sessions (RISA-4205; lib.sh refuse_live_under_test).
 */
export function liveMainRefusal(
  what: string,
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  tmp: string = env.RISA_TEST_TEMP || tmpdir(),
): string | null {
  if (!env.VITEST && !env.RISA_TEST_HOME) return null;
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      // fallback: a path that doesn't exist yet is compared as written.
      return resolve(p);
    }
  };
  const m = real(main);
  const t = real(tmp).replace(/\/+$/, "");
  if (m.startsWith(t + sep)) return null;
  return `${what}: refusing to act on ${m} under a test: it is a real checkout, outside the test run's temp folder ${t}; a test runs it in a fixture repo there (RISA-4205)`;
}

/** What the hash reads of a folder entry. */
type Entry = { name: string; isDirectory(): boolean };

/** The folders whose code files' hash says which dispatcher runs. */
const CODE_DIRS = ["loops", "backlog"];

/** A code file for the hash: a module or a TypeScript file, never a test, a fixture or a declaration file. */
const isCodeFile = (f: string) =>
  /\.(mjs|ts)$/.test(f) &&
  !/\.test\.(mjs|ts)$/.test(f) &&
  !/-fixture\.(mjs|ts)$/.test(f) &&
  !f.endsWith(".d.ts");

/**
 * The hash of the dispatcher's code under ROOT (a checkout): every code file (isCodeFile)
 * directly in each of CODE_DIRS, then those directly in each of its code folders, in name
 * order: a folder, never node_modules, holding at least one TypeScript code file (the rule
 * by which test-loops-files.mjs copyLoopsFolders picks one), or shared/, then the TypeScript code
 * files directly in each folder inside it (loops/providers/adapters/). Each file by its path from
 * ROOT and its content; with no code folder, the flat files' hash. Null when it can't be read.
 */
export function codeHash(root: string) {
  try {
    const h = createHash("sha256");
    const add = (path: string) =>
      h
        .update(`${path}\0`)
        .update(readFileSync(join(root, path)))
        .update("\0");
    for (const d of CODE_DIRS) {
      const entries = readdirSync(join(root, d), { withFileTypes: true });
      const names = entries
        .filter((e: Entry) => !e.isDirectory() && isCodeFile(e.name))
        .map((e: Entry) => e.name)
        .sort();
      for (const f of names) add(`${d}/${f}`);
      const folders = entries
        .filter((e: Entry) => e.isDirectory() && e.name !== "node_modules")
        .map((e: Entry) => e.name)
        .sort();
      for (const sub of folders) {
        const inner = readdirSync(join(root, d, sub), { withFileTypes: true })
          .filter((e: Entry) => !e.isDirectory() && isCodeFile(e.name))
          .map((e: Entry) => e.name)
          .sort();
        if (sub !== "shared" && !inner.some((f: string) => f.endsWith(".ts"))) continue;
        for (const f of inner) add(`${d}/${sub}/${f}`);
        // A context's own folders of TypeScript (loops/providers/adapters/) count too.
        for (const deep of readdirSync(join(root, d, sub), { withFileTypes: true })
          .filter((e: Entry) => e.isDirectory() && e.name !== "node_modules")
          .map((e: Entry) => e.name)
          .sort())
          for (const f of readdirSync(join(root, d, sub, deep)).sort())
            if (f.endsWith(".ts") && isCodeFile(f)) add(`${d}/${sub}/${deep}/${f}`);
      }
    }
    return h.digest("hex").slice(0, 12);
  } catch (e) {
    // fallback: a code folder this root lacks (a partial copy), or a file gone mid-read
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`base: hashing the code under ${root} failed: ${(e as Error).message}`);
    return null;
  }
}

/** This dispatcher's own tool folder: a checkout or a release install. */
export const OWN_ROOT = join(HERE, "..");

/**
 * The loops folder a launch (a start, plan, reopen, resume, keep-alive, requested
 * session or rotate) runs its scripts from, read at launch time (RISA-1125): the release
 * the project at MAIN pins now (landing/pin.ts pinTarget, bin/risa's reading of the pin) when
 * this dispatcher runs from another release and the pinned one is installed, else its
 * own (OWN's). The staleness check re-execs only between ticks, and only when the code
 * hash moved, so a pin moved by this tick's pickup or landing, or a release whose .mjs
 * files hash the same as the last, would otherwise launch the old release's session.sh.
 */
export function launchBin({
  main,
  env = process.env,
  own = OWN_ROOT,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  own?: string;
}) {
  const t = pinTarget({ toolRoot: own, env, cwd: main });
  return t.kind === "run" ? join(t.root, "loops") : join(own, "loops");
}

/** The hash this dispatcher's code had when it started (read now, before any landing). */
export const CODE_AT_START = codeHash(OWN_ROOT);

/** A path with its symlinks resolved, when it exists. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch (e) {
    // fallback: no such path, so nothing to resolve
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`base: resolving ${p} failed: ${(e as Error).message}`);
    return resolve(p);
  }
};

/**
 * The tool folder the `risa` on PATH runs from now, asked of bin/risa itself
 * (`risa --root` prints the folder its own link resolution found), so a moved
 * install link is seen; null when no `risa` answers with one.
 */
export function linkedRoot(env = process.env) {
  try {
    const out = execFileSync("risa", ["--root"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
    return out && !out.includes("\n") && isAbsolute(out) ? out : null;
  } catch (e) {
    // fallback: no `risa` on PATH
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`base: risa --root failed: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Whether a dispatcher whose code is in OWN follows the `risa` link: it runs from
 * a release install (a folder of HOME/.risa/releases) or from the folder the link
 * (LINKED: linkedRoot's) resolves to now. A checkout elsewhere follows its own code.
 */
export function followsLink(own: string, linked: string | null, home: string = homedir()) {
  const o = real(own);
  return (linked !== null && real(linked) === o) || dirname(o) === real(join(home, MACHINE_DIR, "releases"));
}

/** The folder a dispatcher compares and re-execs into: the link's when it follows one that answers, else its own. */
export const codeTarget = (own: string, follows: boolean | undefined, linked: string | null) =>
  follows && linked ? linked : own;

/**
 * The staleness check between ticks: the target folder (codeTarget, the link read
 * now when FOLLOWS), its code's hash, whether that differs from STARTED, and the
 * dispatch.mjs a re-exec runs.
 */
export function staleness({
  started,
  own,
  follows,
  env = process.env,
}: {
  started: string | null;
  own: string;
  follows: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const root = codeTarget(own, follows, follows ? linkedRoot(env) : null);
  const hash = codeHash(root);
  return { root, hash, stale: staleCode(started, hash), script: join(root, "loops", "dispatch.mjs") };
}

/** Stale: both hashes known and different (an unreadable one is never stale). */
export const staleCode = (started: string | null | undefined, now: string | null) =>
  Boolean(started && now && started !== now);
