// The context watch on one hook event of a recorded session: the guards, the stand-down, the heartbeat,
// the size and what the session is told, from the facts it is handed (HookFacts).
//
// Every event feeds the heartbeat (heartbeat.ts); only a finished call (PostToolUse) is sized. It reads
// the transcript it is handed (a Codex session's size is its driver's live number instead:
// context-size.ts sessionSize), writes the size record and stays silent under the limit; past it, it
// adds a reminder to the agent's context (context-reminder.ts). It blocks only a PreToolUse call a
// guard refuses (guardDenial: a Bash kill by pattern, an Agent or Task prompt that is a
// `$(…)` or a placeholder, a question dialog in away mode or where nobody watches) and a retired
// session's (standDownOf). Whose session the hook runs for, a tab's or a headless one's,
// is heartbeat.ts sessionPidFor's rule.
//
// An account swap (`risa account swap`; the machine config's `accounts`): an orchestrator,
// planner, backlog or inbox session whose own account isn't the
// folder it would open on now, the current account's (accountChoice; a repo's own pin
// or RISA_CLAUDE_CONFIG_DIR is never a swap), is told once per swap how to hand off
// (handoff-line.ts; a hand-opened planner, with no managed record, is told it
// carries on here or reopens with `plan --open` on the new account), whatever its size; the record keeps the swap's `at` it told
// (swapToldAt). A session whose record names its own `account` (the lane's, account-choice.ts
// laneAccountStep) compares with that one instead and is told once per `accountAt`. One its
// launch had seen is never told (swap-seen.ts). Its subagents are never told.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import {
  accountChoice,
  accountKey,
  accountsProgram,
  adapterFor,
  currentAccountOf,
  hookInput,
  unknownProgram,
} from "../providers/door.ts";
import { countsAs, topicOfName } from "../roles/door.ts";
import { updateRecord } from "../shared/update-record.ts";
import { denyDialog } from "./away.ts";
import { reportGoneCompanion } from "./companion-gone.ts";
import { hookDecision, inboxRotate, planCarryOnLine } from "./context-reminder.ts";
import type { Reason } from "./context-reminder.ts";
import { contextDirOf, limitsFor, limitsOfRecord, remindMsOf, sessionSize } from "./context-size.ts";
import { recordHeartbeat, sessionPidFor } from "./heartbeat.ts";
import { say } from "./hook-say.ts";
import { inboxEvent, recordInbox } from "./inbox-socket.ts";
import { isLead } from "./lead-name.ts";
import { readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { sawSwap, swapNow } from "./swap-seen.ts";

const require = createRequire(import.meta.url);
/** This module's folder: the guards beside it. */
const HERE = dirname(fileURLToPath(import.meta.url));

/** The hook events that wake the state tender, so the session's new turns reach the hub at once (RISA-2935). */
const WAKE_EVENTS = new Set(["Stop", "UserPromptSubmit", "PostToolUse"]);

/**
 * What the watch is handed of other areas' facts and acts, each called only for the event that needs it
 * (context.ts gathers them): it reads no mailbox, job or plan itself.
 */
export type HookFacts = {
  /** Wakes this machine's state tender, so the session's new turns reach the hub; never throws. */
  wake: (env: NodeJS.ProcessEnv) => void;
  /** Starts the message watcher when none runs, for INPUT's event (messaging's). */
  startWatch: (input: any, sessions: string, env: NodeJS.ProcessEnv, now: number) => void;
  /** Writes the hand-off of the subagent slice whose end the event RAW is (build's), of the session recorded as SESSION. */
  sliceHandoff: (raw: string, session: SessionRecord, env: NodeJS.ProcessEnv) => void;
  /** Whether TOPIC's plans are the planning store's (planning's). */
  storeTopic: (topic: string, env: NodeJS.ProcessEnv) => boolean;
  /** Why a session's shell may not run COMMAND, typed in the folder CWD, itself: a heavy check (testing's), or "". */
  heavyCheck: (command: string, cwd: string, env: NodeJS.ProcessEnv) => string;
  /** The line of a side job's result that fails it for WHY. */
  failedLine: (why: string) => string;
};

/**
 * The hook's turn: its `output` (the JSON for claude, or "") and `told` the size step's reason when it spoke
 * of the size (hookDecision's; for a subagent's call, the subagent's), else null. No mail is
 * read, stamped or told. Nothing of the choice is kept in the session's record. Throws on
 * anything unreadable.
 */
export function hookTurn(
  raw: string,
  facts: HookFacts,
  env: NodeJS.ProcessEnv,
  now: number,
): { output: string; told: Reason | null } {
  const quiet = { output: "", told: null };
  const denied = guardDenial(raw, facts, env);
  if (denied) return { ...quiet, output: denied };
  const name = env.RISA_SESSION_NAME;
  const sessions = env.RISA_SESSIONS_DIR;
  if (!name || !sessions) return quiet;
  const session = readRecord(sessions, name);
  if (!session) return quiet;
  const input = JSON.parse(raw);
  // A retired session's conversation, resumed by Claude Code's job host, stands down (RISA-4382).
  const down = standDownOf(input, session, name, sessions, env);
  if (down !== null) return { ...quiet, output: down };
  const pid = sessionPidFor(env, session, input);
  if (!pid) return quiet;
  try {
    // Its pid is the record's, as sessionPidFor read it above.
    recordHeartbeat(input, env, now, session as SessionRecord & { pid: number });
  } catch {
    // fallback: the heartbeat never hurts the size watch, and the hook says nothing (an unwritable heartbeat folder)
  }
  if (WAKE_EVENTS.has(input?.hook_event_name)) facts.wake(env);
  if (inboxEvent(input, session)) {
    try {
      recordInbox(env, input);
    } catch (e) {
      say("the inbox socket wasn't recorded", e); // it never hurts the size watch
    }
  }
  // No watcher running (a drained dispatcher): this session's turn starts one (offload-last-hop-4).
  facts.startWatch(input, sessions, env, now);
  reportGoneCompanion(hookInput(input)?.event ?? null, session, { sessions, name, env });
  try {
    // An orchestrator's subagent slice ending: its hand-off file (RISA-1352).
    if (input?.hook_event_name === "SubagentStop") facts.sliceHandoff(raw, session, env);
  } catch (e) {
    say("the slice hand-off wasn't written", e); // it never hurts the size watch
  }
  // Only a finished call is sized; the other events are the heartbeat's alone.
  const c = hookInput(input);
  if (!c) return quiet;
  if (c.event !== null && c.event !== "PostToolUse") return quiet;
  const size = sizeReminder(input, c, { session, name, pid, sessions }, facts, env, now);
  const choice = { told: size.reason };
  if (!size.message) return { ...choice, output: "" };
  const additionalContext = size.message;
  const output = JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } });
  return { ...choice, output };
}

/** The guards a PreToolUse call runs through, by tool: the guard's file, its name in a failure line, and the input it reads. */
const GUARDS = {
  Bash: { file: "kill-guard.ts", name: "kill guard", field: "command" },
  Agent: { file: "agent-prompt-guard.ts", name: "agent prompt guard", field: "prompt" },
  Task: { file: "agent-prompt-guard.ts", name: "agent prompt guard", field: "prompt" },
  Read: { file: "machine-file-guard.ts", name: "machine file guard", field: "file_path", args: ["read"] },
} as Record<string, { file: string; name: string; field: string; args?: string[] }>;

/** The guard a subagent's Bash call runs through after the kill guard (RISA-2669). */
const SUBAGENT_GUARD = {
  file: "subagent-message-guard.ts",
  name: "subagent message guard",
  field: "command",
};

/** The guard every Bash call runs through after the kill guard: a command that waits on stdin, which a session's shell never closes (RISA-3452). */
const STDIN_GUARD = { file: "stdin-guard.ts", name: "stdin guard", field: "command" };

/** The guard every Bash call runs through after the stdin guard: a command that prints ~/.risa/machine.json whole, the hub's password with it (RISA-3937). */
const MACHINE_GUARD = {
  file: "machine-file-guard.ts",
  name: "machine file guard",
  field: "command",
  args: ["bash"],
};

/** The stand-down's output for INPUT (stand-down.ts standDown), or null when the session carries on or the check fails. */
function standDownOf(
  input: any,
  session: SessionRecord,
  name: string,
  sessions: string,
  env: NodeJS.ProcessEnv,
): string | null {
  try {
    // Loaded when first used, a copy of the scripts without it has none.
    const { standDown }: typeof import("./stand-down.ts") = require("./stand-down.ts");
    return standDown(input, session, name, sessions, env);
  } catch (e) {
    say("the stand-down check failed", e); // it never hurts the hook
    return null;
  }
}

/**
 * A PreToolUse call a guard refuses: a Bash command that kills by pattern (kill-guard.ts,
 * RISA-2850), waits on stdin (stdin-guard.ts, RISA-3452) or prints the machine config whole
 * (machine-file-guard.ts, RISA-3937, a Read of it too), a subagent's Bash `message` send, which goes out as its orchestrator
 * (subagent-message-guard.ts, RISA-2669: only a call whose input has `agent_id`, never
 * the session's own nor a headless slice's), or an Agent or Task prompt the agent can't
 * get as meant, a `$(…)` or a placeholder (agent-prompt-guard.ts, RISA-1619). The hook's
 * deny decision, or "". Each guard runs as its own process: a module backlog.mjs reaches
 * imports no .ts, and a copy of the scripts without it has none. A guard that fails allows
 * the call and says so on stderr, which context-link.sh shows the session as the hook's
 * systemMessage (RISA-2928). A heavy check typed straight into the shell is refused in this process, by what
 * testing says of it (`heavyCheck`, RISA-6020). An AskUserQuestion call is refused in this process, by away.ts, with no
 * field of it read: the hand (chat-hand.ts) refuses it too, and here it keeps the heartbeat from
 * holding a call that never opened.
 */
function guardDenial(raw: string, facts: Pick<HookFacts, "heavyCheck">, env: NodeJS.ProcessEnv): string {
  let text: unknown;
  let cwd = "";
  let bash: boolean;
  let guards: { file: string; name: string; field: string; args?: string[] }[];
  try {
    const input = JSON.parse(raw);
    if (input?.hook_event_name !== "PreToolUse") return "";
    if (input.tool_name === "AskUserQuestion")
      return denyDialog({ subagent: Boolean(hookInput(input)?.agent), env });
    const guard = Object.hasOwn(GUARDS, input?.tool_name) ? GUARDS[input.tool_name] : undefined;
    if (!guard) return "";
    text = input?.tool_input?.[guard.field];
    bash = guard === GUARDS.Bash;
    if (typeof input.cwd === "string") cwd = input.cwd;
    guards = guard !== GUARDS.Bash ? [guard] : [guard, STDIN_GUARD, MACHINE_GUARD];
    if (guard === GUARDS.Bash && hookInput(input)?.agent) guards.push(SUBAGENT_GUARD);
  } catch {
    // fallback: not this hook's payload: nothing to guard
    return "";
  }
  if (typeof text !== "string") return "";
  for (const guard of guards) {
    const why = runGuard(guard, text);
    if (why) return denied(why);
  }
  if (!bash) return "";
  try {
    const why = facts.heavyCheck(text, cwd || process.cwd(), env);
    return why && denied(why);
  } catch (e) {
    say("the check queue's guard failed, the call is allowed", e);
    return "";
  }
}

/** The hook's deny decision for WHY. */
const denied = (why: string) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: why,
    },
  });

/** GUARD's refusal for TEXT, or "" (a guard that fails: "", its failure on stderr). */
function runGuard(guard: { file: string; name: string; args?: string[] }, text: string) {
  try {
    const args = guard === SUBAGENT_GUARD ? [toolCmd.prd] : (guard.args ?? []);
    return execFileSync(process.execPath, [join(HERE, guard.file), ...args], {
      input: text,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 5000,
    });
  } catch (e) {
    const err = e as any;
    // The error's own line (`Error: Cannot find module …`), not the stack's first.
    const lines = String(err?.stderr || err?.message || err)
      .trim()
      .split("\n");
    const detail = lines.find((l) => /\bError\b/.test(l)) ?? lines[0];
    process.stderr.write(`context: the ${guard.name} failed, the call is allowed: ${detail}\n`);
    return "";
  }
}

/**
 * The size step: the reminder for this call and its reason, each null when quiet.
 */
function sizeReminder(
  input: any,
  c: any,
  { session, name, pid, sessions }: { session: any; name: string; pid: number; sessions: string },
  facts: HookFacts,
  env: NodeJS.ProcessEnv,
  now: number,
) {
  const dir = contextDirOf(sessions);
  const loop = Boolean(c.agent);
  const backlog = session.kind === "backlog";
  const inbox = session.kind === "inbox" ? inboxRotate(dirname(dirname(sessions))) : "";
  const tender = session.kind === "tender";
  const coordinator = session.kind === "coordinator";
  // A side agent's job id: its session's name, side-<id>.
  const side =
    session.kind === "side" ? { id: topicOfName(name, "side") ?? name, failedLine: facts.failedLine } : null;
  if (loop && (backlog || inbox || tender || coordinator)) return { message: null, reason: null };
  const planTopic = session.topic || topicOfName(name, "plan") || name;
  const plan =
    session.kind === "plan" ? { topic: planTopic, store: () => facts.storeTopic(planTopic, env) } : null;
  const builder =
    !loop && session.builder === true
      ? { conversation: typeof session.sessionId === "string" ? session.sessionId : null }
      : null;
  const transcript = loop && !unknownProgram(session) ? adapterFor(session).wrote.agentLog(c) : c.transcript;
  const size = sessionSize(session, { sessions, name, pid, transcript, agent: loop });
  if (size === null) return { message: null, reason: null };
  const swap = loop ? null : swapNotice(session, name, sessions, env, facts.storeTopic, inbox);
  const id = c.agent;
  const file = loop ? join(dir, ".agents", name, `${id}.json`) : join(dir, `${name}.json`);
  const limits = limitsOfRecord(session, { env });
  let said: { message: string | null; reason: Reason | null } = { message: null, reason: null };
  updateRecord(file, (current) => {
    // A new session under this name: its old agents' records go too.
    if (!loop && current && current.pid !== pid)
      rmSync(join(dir, ".agents", name), { recursive: true, force: true });
    const d = hookDecision(current, {
      pid,
      size,
      now,
      limit: limits.soft,
      urgent: limits.urgent,
      // A backlog or inbox session's hard limit for the dispatcher's follow-up is the orchestrator's.
      hard: limits.hard ?? limitsFor("prd", { env }).hard ?? undefined,
      remindMs: remindMsOf(env),
      loop,
      backlog: backlog && !isLead(session),
      lead: isLead(session),
      inbox,
      tender,
      coordinator,
      side,
      plan,
      builder,
      swap,
    });
    said = { message: d.message, reason: d.reason };
    return d.record;
  });
  return said;
}

/**
 * The account swap SESSION must hear of, or null: with the machine config's `accounts`,
 * when its own account isn't the folder it would open on now: its record's `account` when
 * listed (`at`: its `accountAt`), else the current account's (`at`: the swap's); a pin or
 * RISA_CLAUDE_CONFIG_DIR choosing the folder is never a swap, nor is one the session's launch had seen
 * (swap-seen.ts): a fresh session would open where this one did. Never throws. INBOX: the inbox
 * session's rotate command; STORETOPIC: HookFacts'. A planner's line is made when told.
 */
export function swapNotice(
  session: any,
  name: string,
  sessions: string,
  env: NodeJS.ProcessEnv,
  storeTopic: HookFacts["storeTopic"],
  inbox = "",
): { at: string; line: string | (() => string) } | null {
  try {
    // Loaded when first used, as host.ts does: a copy of the scripts without them (a
    // test's) has no accounts.
    const { handOffLine }: typeof import("./handoff-line.ts") = require("./handoff-line.ts");
    const {
      accountsOf,
      loadMachineConfig,
    }: typeof import("../config/machine.ts") = require("../config/machine.ts");
    const machine = loadMachineConfig({ env });
    const accounts = accountsOf(machine);
    // A record's own account (the lane's, RISA-1194) is the one it opens on, told once per
    // `accountAt`; else the machine's current account, once per swap.
    const { lane, at, mark } = swapNow(session, accounts, env);
    const current = lane ?? currentAccountOf(machine, env);
    if (!accounts.length || !current || sawSwap(env, mark)) return null;
    // The folder it would open on now: that account's, unless a pin chose another.
    const main = dirname(dirname(sessions));
    const choice = accountChoice({
      main,
      pin: countsAs(session.kind).project,
      account: lane?.name,
      env,
      // No hub call in a hook. A lane the fleet's lock moved (its record's `accountLock`, the dispatcher's)
      // opens on its record's account whatever a pin says, as its next launch will.
      lock: lane && session.accountLock === true ? lane.name : false,
    });
    const to = accountKey(current.dir, env);
    if (accountKey(choice?.dir, env) !== to) return null;
    const own = accountsProgram().account.key(env);
    if (own === to) return null;
    const of = (key: string | null) =>
      accounts.find((a) => accountKey(a.dir, env) === key)?.name ?? key ?? "Claude Code's default folder";
    const topic = session.topic || topicOfName(name, "prd") || topicOfName(name, "plan") || name;
    // A hand-opened planner (no managed record) is never ended with no replacement. A
    // planner's line is made only when it is told (storeTopic may run a child node).
    if (session.kind === "plan") {
      const from = of(own);
      const line = () =>
        session.managed
          ? (handOffLine("plan", topic, from, current.name, {
              lane: Boolean(lane),
              store: storeTopic(topic, env),
            }) ?? "")
          : planCarryOnLine(topic, from, current.name, storeTopic(topic, env));
      return { at, line };
    }
    const line = handOffLine(session.kind, topic, of(own), current.name, {
      inbox,
      lane: Boolean(lane),
      builder: session.builder === true,
      lead: isLead(session),
    });
    return line ? { at, line } : null;
  } catch (e) {
    say("the account swap's hand-off line wasn't made", e);
    return null;
  }
}
