// The dispatcher's base (moved from loops/dispatch.mjs): its constants and cadence
// helpers, the session and helper lines, the refusal to act on a live checkout under a
// test, the release a launch runs, and the code this dispatcher started with. HERE is the
// loops folder (code-stamp.ts's) and OWN_ROOT the tool's root.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { REOPEN_OPTIONS } from "../scheduling/door.ts";
import type { AgentCli } from "../config/machine.ts";
import { HERE, codeHash } from "./code-stamp.ts";
import { pinTarget } from "../fleet/door.ts";
import { describe } from "../roles/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { toolCmd } from "../config/config.ts";
import { AGENT_CLI_VAR, scriptLoops } from "../sessions/door.ts";
import { recordHelper } from "./push-helpers.ts";
import { adapterFor } from "../providers/door.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";

/** How often an idle tick runs `tidy --yes`. */
export const TIDY_EVERY_MS = 3600_000;
/** How often the pickup (`dev-sync`) runs by default, in seconds (RISA_PICKUP_EVERY). */
export const PICKUP_EVERY_S = 300;
/** The longest a pickup may take before the tick gives up on it (a hung fetch). */
export const PICKUP_TIMEOUT_MS = 120_000;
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

export { HERE };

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
 * MODEL: the planner's (planning/planner-model.ts) or the orchestrator's (dispatch/lander-model.ts), else its kind's own (roles/table.ts).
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

/** This dispatcher's own tool folder: a checkout or a release install. */
export const OWN_ROOT = join(HERE, "..");

/**
 * The loops folder a launch (a start, plan, reopen, resume, keep-alive, requested
 * session or rotate) runs its scripts from, read at launch time (RISA-1125): the release
 * the project at MAIN pins now (fleet/pin.ts pinTarget, bin/risa's reading of the pin) when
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
