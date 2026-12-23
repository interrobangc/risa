// The context watch as a program: the hook every recorded session's events run, and `risa context`.
//
// session.sh gives `prd`, `plan`, `backlog` and inbox sessions their settings file and a side
// agent its hooks (launch-facts.ts), hooks that run `context.ts hook`
// on PreToolUse, PostToolUse, PostToolUseFailure, SubagentStop, Stop,
// UserPromptSubmit and Notification. This module gathers what the watch needs of other areas, each as a
// function called only for the event that needs it (the hook runs on every tool call), and hands it to
// context-hook.ts. An error in the hook is swallowed (exit 0, no output). The sizes and limits are
// context-size.ts's, the reminders context-reminder.ts's.
//
//   context                    the calling session's size and its limits
//   context --keep "<why>"     leave it alone for RISA_CONTEXT_KEEP_MIN (30)
//   context --all [--json]     every live session (each JSON row's `label`: its flavor label, or null;
//                              its `model`: the session record's, or null)
//
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, toolCmd } from "../config/config.ts";
import { hookStartWatch } from "../messaging/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { updateRecord } from "../shared/update-record.ts";
import { hookTurn as turnOf } from "./context-hook.ts";
import type { HookFacts } from "./context-hook.ts";
import {
  configOrNull,
  contextDirOf,
  keepMsOf,
  kilo,
  liveSizes,
  recordLimits,
  sameConversation,
  sizeNote,
  sizeRecord,
} from "./context-size.ts";
import { sessionPidFor } from "./heartbeat.ts";
import { say } from "./hook-say.ts";
import { defaultDir, readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { waitWithin } from "./wait-within.ts";

const require = createRequire(import.meta.url);

/** Wakes this machine's state tender (fleet/tender-wake.ts wakeTender); never throws, says nothing. */
function wakeStateTender(env: NodeJS.ProcessEnv) {
  try {
    // Loaded only now, by URL: a literal import of a .ts fails the node_modules guard.
    if (import.meta.url.includes("/node_modules/")) require("../commands/ts-hook.mjs");
    const { wakeTender }: { wakeTender: (env: NodeJS.ProcessEnv) => boolean } = require(
      fileURLToPath(new URL("../fleet/tender-wake.ts", import.meta.url)), // hooked above: ts-hook.mjs
    );
    wakeTender(env);
  } catch {
    // fallback: no wake (a copy of the scripts without it); the tender scans at its own time
  }
}

/**
 * Whether TOPIC's plans are the planning store's (plan-home.ts planHome, from the store
 * clone's last fetched copy: a hook never fetches). Asked of a child node only when a
 * message is due: the store module's graph has a top-level await, so this sync hook can't
 * load it, and loading it on every tool call would cost each one. False on any failure
 * (no setting, no backlog scripts beside these, no fetched copy), as for a repo topic:
 * the words then are today's.
 */
export function storeTopic(topic: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const config = configOrNull(env);
    if (!config || config.inbox?.planning !== true) return false;
    const here = dirname(fileURLToPath(import.meta.url));
    const code = `const [topic, configMod, homeMod] = process.argv.slice(1);
      const { loadConfig } = await import(configMod);
      const { planHome } = await import(homeMod);
      process.stdout.write(planHome(loadConfig().config, topic, { fetch: false }));`;
    const homeMod = join(here, "..", "planning", "door.ts");
    const home = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        code,
        // The topic first: a module path there would run config.ts's own command (isMain).
        topic,
        join(here, "..", "config", "config.ts"),
        homeMod,
      ],
      { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 },
    );
    return home === "store";
  } catch {
    // fallback: no setting, scripts or fetched copy: a repo topic's words
    return false;
  }
}

/** The longest the hook waits for a subagent slice's hand-off writer: its own limit is 10 s (context-settings.json). */
const WRITER_MS = 5000;
/** The writer's own end, in seconds. */
const WRITER_ENDS = 60;

/**
 * Starts build's hand-off writer (build/handoff-hook.ts subagent) on the event RAW, for an orchestrator's record
 * SESSION alone, and waits for it. By its path, as a process: a hook of its own in the settings would miss
 * every orchestrator already running. Past the limit it goes on alone: ended, the slice's hand-off would be
 * lost, as nothing writes it later (RISA-5090). What it says goes on to stderr; its failure is thrown.
 */
function writeSubagentHandoff(raw: string, session: SessionRecord, env: NodeJS.ProcessEnv) {
  if (session.kind !== "prd") return;
  const writer = fileURLToPath(new URL("../build/handoff-hook.ts", import.meta.url));
  const command = [process.execPath, writer, "subagent"];
  const { code, said } = waitWithin(command, { input: raw, env, ms: WRITER_MS, ends: WRITER_ENDS });
  if (code === 0) return void process.stderr.write(said);
  // What it warned of may be why it failed: that goes on too, and the failure is said apart.
  const lines = said.trim().split("\n");
  const warned = lines.filter((l) => l.startsWith("slice-handoff: "));
  if (warned.length) process.stderr.write(`${warned.join("\n")}\n`);
  if (code === null)
    return void console.error(
      `context: the slice hand-off is still being written after ${WRITER_MS / 1000} s`,
    );
  // The error's own line, not a stack's first or node's last.
  const rest = lines.filter((l) => !warned.includes(l));
  throw new Error(rest.find((l) => /\bError\b/.test(l)) || rest.at(-1) || `its writer exited ${code}`);
}

/** The other areas' facts, each module loaded when first used: a copy of the scripts without it has none. */
const FACTS: HookFacts = {
  wake: wakeStateTender,
  startWatch: hookStartWatch,
  sliceHandoff: writeSubagentHandoff,
  storeTopic,
  failedLine: (why) => {
    const { failedLine }: typeof import("./agent-job-result.ts") = require("./agent-job-result.ts");
    return failedLine(why);
  },
};

/** The hook's turn on this machine's facts (context-hook.ts hookTurn). */
export const hookTurn = (raw: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()) =>
  turnOf(raw, FACTS, env, now);

/** The hook: its output for this input (the JSON for claude, or ""). Throws on anything unreadable. */
export const runHook = (raw: string, env = process.env, now = Date.now()) => hookTurn(raw, env, now).output;

function cli(args: string[]) {
  const sessions = defaultDir();
  const dir = contextDirOf(sessions);
  if (args[0] === "--all") {
    const rows = liveSizes(sessions);
    if (args.includes("--json")) console.log(JSON.stringify(rows));
    else for (const r of rows) console.log(`${r.name}  ${r.note}`);
    return 0;
  }
  if (args.length && args[0] !== "--keep") {
    console.error(`usage: ${toolCmd.prd} context [--keep "<why>" | --all [--json]]`);
    return 2;
  }
  const keeping = args[0] === "--keep";
  const why = (args[1] ?? "").trim();
  if (keeping && !why) {
    console.error(`context --keep needs the reason: ${toolCmd.prd} context --keep "<why>"`);
    return 2;
  }
  const name = process.env.RISA_SESSION_NAME;
  const session = name ? readRecord(sessions, name) : null;
  // The hooks' rule (sessionPidFor): a tab's RISA_SESSION_PID, else a headless record's
  // pid by RISA_SESSION_ID (its shell carries no pid; RISA-1191). The keep keys on it.
  const pid = sessionPidFor(process.env, session, { session_id: process.env.RISA_SESSION_ID ?? "" });
  if (!name || !pid || !session) {
    console.error("context: this shell isn't in a session the wrapper started with the context watch");
    return keeping ? 1 : 0;
  }
  if (keeping) {
    // A loop's shell carries its orchestrator's session: its keep would silence the wrong one.
    let branch = "";
    try {
      branch = execFileSync("git", ["branch", "--show-current"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      // fallback: not in a repo: nothing to refuse on
    }
    if (branchKinds().is(branch, "slice")) {
      console.error("context --keep is the orchestrator's: a loop hands off instead");
      return 1;
    }
    const until = new Date(Date.now() + keepMsOf()).toISOString();
    updateRecord(join(dir, `${name}.json`), (current) => ({
      ...(sameConversation(current, pid, session.builder === true ? (session.sessionId as string) : null)
        ? current
        : {}),
      pid,
      keep: { reason: why, until },
    }));
    console.log(`${name}: left alone until ${until}: ${why}`);
    return 0;
  }
  const record = sizeRecord(dir, name, pid);
  const { soft: limit, hard } = recordLimits(session);
  const limits =
    limit === null
      ? "a builder: no limit"
      : `soft ${kilo(limit)}, ${hard === null ? "no hard limit" : `hard ${kilo(hard)}`}`;
  console.log(`${name}: ${sizeNote(record, { limit, hard })} (${limits})`);
  return 0;
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "hook") {
    // The hook can never hurt a session: no output and exit 0 on any error.
    try {
      const out = runHook(readFileSync(0, "utf8"));
      if (out) process.stdout.write(out);
    } catch (e) {
      // fallback: input that is no JSON (a SyntaxError) isn't this hook's payload
      if (!(e instanceof SyntaxError)) say("the hook failed", e);
    }
    process.exit(0);
  }
  try {
    process.exit(cli(args));
  } catch (e) {
    console.error(`context: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
