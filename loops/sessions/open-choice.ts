// The session opener's choice (commands/open-front.ts prints it, open-session.sh launches it): given a prd, plan
// or hotfix worktree, or a recorded backlog or recovery session, the command that brings its session back, started through
// session.sh so it is recorded (.loops/.sessions/<session>.json).
//
//   - a prd, plan or hotfix worktree's session is a background one (session.sh --headless, `claude --bg`):
//     fresh, with the resume prompt:
//       prd:  cd <dir> && loops/sessions/session.sh prd-<topic> [--auto] [--managed] --headless -- --model <orchestratorModelFor's> --permission-mode <p> --remote-control prd-<topic> \
//               "$(loops/prompt.sh orchestrator <topic> --resume [--auto])"
//       plan: the same with plan-<topic>, the planner's model (opus, or fable for a `design-fable` row) and "$(loops/prompt.sh plan <topic> [--auto])"
//       hotfix: the same with hotfix-<name>, the recorded model and "$(loops/prompt.sh hotfix <name>)"
//   - a backlog or recovery session, always fresh in the main checkout (it holds
//     many conversations, so --continue could resume the wrong one), on its
//     recorded model; a researcher as a researcher (--role, its own prompt); a task is refused.
//   - the tender (the lane-keeping session, kind and name `tender`), always fresh
//     in the main checkout under the Remote Control name `tender`, on
//     RISA_TENDER_MODEL (default sonnet) whatever the record says:
//       cd <main> && <this checkout>/loops/sessions/session.sh tender --kind tender [--managed] --alone start --headless -- --model <m> --permission-mode <p> [--tools <machine.json's sessions.tenderTools>] --remote-control tender "$(loops/prompt.sh tender)"
//   - the coordinator (the project's standing session, kind and name
//     `coordinator`), always fresh in the main checkout under the Remote Control
//     name `coordinator (<project>)` (risa.json's name), on opus whatever the record says:
//       cd <main> && <this checkout>/loops/sessions/session.sh coordinator --kind coordinator [--managed] --alone start --headless -- --model opus --permission-mode <p> --remote-control 'coordinator (<project>)' "$(loops/prompt.sh coordinator)"
//     Both start --alone start (RISA-2123): two opens that pass the checks below at once (a
//     keep-alive or a release cycle's reopen racing a by-hand open)
//     start one session, the other's session.sh exiting 3 with nothing started. A rotation
//     never comes through here (rotate-into.sh runs session.sh itself), and backlog and
//     recovery sessions, which a rotation may open over a live record, go without it.
//   - the inbox session, always fresh through the launcher's `risa inbox` (which checks its
//     bare directory and gives it its settings), in its recorded directory, on
//     the inbox command's model (Sonnet at low effort) whatever the record says, so
//     a record from an older default never holds it there; --no-pin keeps this release:
//       cd <main> && <this checkout>/bin/risa --no-pin inbox --dir <dir> [--managed] --headless
//
// A session whose session.sh is still starting (its start claim, sessions.ts pending,
// RISA-1961) is refused, whatever its kind: its record shows no live pid until the exec.
// A live one is refused too (a live headless one is attached to): a prd or plan session
// as much as the rest, so a resume and a fresh start never run two orchestrators on one
// worktree (RISA-2022).
//
// Every command but the inbox's (risa inbox) and a headless resume (its saved
// options keep it) names its permission mode, --permission-mode <p> after the model:
// the machine config's sessions.permissionMode, default auto (machine.ts
// permissionModeOf, RISA-1391). session.sh adds the same to any start that names none.
//
// Run-through (--auto) is the plan's _Status_ saying so, or the session's last
// record having been run-through (carried over to the new record); a run-through
// planner is the unattended one (prompt.sh plan --auto). `managed` (the
// dispatcher started it) is carried over from the record the same way. A record
// marked `rotating` (a rotation cut short) always gets a fresh session, never
// --continue, so the long conversation it was replacing doesn't come back. So does one
// with any `lander` mark (fix-lander, PRD _The switch_): the closer after a lander wave, or a
// restart of it, starts fresh with the resume prompt, never the conversation the start ended.
//
// An orchestrator's model (orchestratorModelFor, build/lander-model.ts, RISA-1884): opus for a record
// with `landerBack` (a wave handed back); else its row's answer (read time-limited, as
// plannerModelFor reads a planner's: a `lander` row takes the project's `lander.model` or the
// machine's `sessions.landerModel`, and with neither set is as a row without the flag; a
// `builder-fable` row takes Fable, RISA-5141); else, or when the row can't be read, the recorded
// model, else opus.
//
// session.sh is named by absolute path from the checkout running the opener, so
// a worktree older than the wrapper (not yet synced with dev) still reopens.
//
// The session names stay prd-<topic> and plan-<topic>, so Remote Control still
// reaches them.
//
// A resumed session always gets a first message (a background resume takes one): a prd or
// plan one with --carry-on (the dispatcher's resume after a usage limit,
// dispatch/resume-decision.ts) the carry-on prompt (carryOnPrompt), else its resume prompt;
// a hotfix its own prompt, --carry-on or not. A fresh one has its resume prompt already.
//
// Every worktree session is a headless one (session.sh --headless; headless.ts is the one
// file that runs claude's background commands, so its CLI gives the attach line and
// session.sh its resume mode), chosen for apart:
//   - live: mode `attach`, the command `headless.ts attach-line <name>`'s line
//     (open-session.sh prints it);
//   - dead, not rotating, its configDir the folder the session now gets (the host
//     layer's choice for its kind) and a transcript of its sessionId under that
//     folder's projects: mode `resume`, its conversation woken headless with the
//     resume prompt (the carry-on prompt with --carry-on) as the only claude arg:
//       cd <dir> && <this checkout>/loops/sessions/session.sh <session> --headless --resume [--auto] [--managed] -- "<prompt>"
//   - dead otherwise (rotating, an account swap, no transcript): mode `fresh`,
//     the fresh command above (it keeps the resume prompt).
//
// A Codex record (cli codex) is never attached to (no Remote Control). With a sessionId, live or
// dead, mode `resume`: headless.ts's resume sends the prompt to a live driver as input, or replaces
// a dead one with a driver resuming the thread (a dead record under a rotation cut short or a lander
// mark starts fresh):
//   cd <dir> && <this checkout>/loops/sessions/session.sh <session> --headless --cli codex --resume [--auto] [--managed] -- "<prompt>"
// Without one, live it is refused; dead, mode `fresh`, headless, on
// Codex with the role's model (its `agents` entry's, else the record's),
// the prompt rendered for Codex (RISA_AGENT_CLI=codex), the carry-on prompt on top with
// --carry-on:
//   cd <dir> && <this checkout>/loops/sessions/session.sh <session> [--auto] [--managed] --headless --cli codex -- --model <m> "$([<carry-on>;] RISA_AGENT_CLI=codex loops/prompt.sh …)"
//
// chooseFor is a worktree's, chooseMainFor a backlog, recovery, inbox, tender or coordinator record's; each
// gives {session, kind, topic, mode, auto, managed, command} (the main backlog session's adds title: its
// captain, its Remote Control name; a headless launch adds headless: true). What the other areas know (a
// topic's row, its plan, the models they choose) is handed in: OpenFacts, commands/open-front.ts's.
// Env: the Claude folders' stand-ins for tests (host.ts); RISA_INBOX_DIR (the inbox session's directory when its record has none;
// default ~/.risa/inbox); RISA_TENDER_MODEL (the tender's model, default sonnet); RISA_SESSIONS_DIR (default .sessions beside the worktree).
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scriptLoops } from "./release-script.ts";
import { isHeadless, readRecord } from "./record.ts";
import { accountChoice, accountEnv, accountsProgram, adapterFor, programOf } from "../providers/door.ts";
import { AGENT_CLI_VAR } from "./agent-cli.ts";
import { keptStart } from "./kept-model.ts";
import { programFor } from "./program-choice.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { CAPTAIN_SESSION, pickCaptain } from "./captain.ts";
import { inboxDirOf } from "./inbox-place.ts";
import { countsAs, describe, topicOfName } from "../roles/door.ts";
import { pendingPid } from "./start-claim.ts";
import { recordLive } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import type { Machine } from "../config/machine.ts";
import { branchKinds, configIn, loadConfig, toolCmd } from "../config/config.ts";
import {
  DEFAULT_PERMISSION_MODE,
  landerModelOf,
  loadMachineConfig,
  permissionModeOf,
  tenderToolsOf,
} from "../config/machine.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";

/** A word safe in a shell line as is, else single-quoted. */
const sh = (s: string) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** WORDS as a shell line's, a space after each. */
const shWords = (words: string[]) => words.map((w) => `${sh(w)} `).join("");

/** The wrapper beside this file: the opener's own checkout, which every worktree may not have yet. */
const ownSessionSh = fileURLToPath(new URL("./session.sh", import.meta.url));

/** The recorded sessions with no worktree of their own, and the prompt.sh role each opens with. */
const MAIN_PROMPTS: Record<string, string> = {
  backlog: "backlog",
  recovery: "recover",
  inbox: "inbox",
  tender: "tender",
  coordinator: "coordinator",
};

/** The tender's session and Remote Control name. */
const TENDER = "tender";
/** The coordinator's session name. */
const COORDINATOR = "coordinator";

/** The logs a session's conversation is looked for in: those of the machine's accounts. */
const logs = () => accountsProgram().wrote;

/**
 * The first message of a continued prd or plan session: after a usage limit
 * (--carry-on, the default), else after any other reopen (a restart, a crash, a
 * stop), which also names whatever it was waiting on as stale. The words are
 * words.md's, read when called.
 */
export function carryOnPrompt(
  kind: "prd" | "plan" | "hotfix",
  topic: string,
  { usageLimit = true }: { usageLimit?: boolean } = {},
) {
  return fragmentText("carry-on", wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map([
      ["topic", topic],
      ["prd", toolCmd.prd],
      ["branch", branchKinds().branch("prd", topic)],
    ]),
    on: new Set([...(usageLimit ? ["usage"] : []), ...(kind === "plan" ? ["plan"] : [])]),
  });
}

/**
 * A headless record's facts: whether its session is live, the config folder the
 * session would now get, and whether that folder has its conversation's transcript.
 */
export type HeadlessFacts = {
  live: boolean;
  configDir: string | null;
  transcript: boolean;
  attachLine?: string;
};

/** What the areas above know of a topic, for the choice of its session. */
export type OpenFacts = {
  /** Whether the plan of TOPIC in the worktree DIR says run-through in its _Status_. */
  runsThrough: (dir: string, topic: string) => boolean;
  /** The model TOPIC's planner opens on, MAIN its main checkout. */
  plannerModel: (topic: string, main: string) => string | undefined;
  /** TOPIC's registry row in MAIN's backlog (a hub read time-limited), else null. */
  row: (topic: string, main: string, o: { config: Record<string, any>; env: NodeJS.ProcessEnv }) => unknown;
  /** The model an orchestrator opens again on, by its row, its record and the two keys (build/lander-model.ts). */
  orchestratorModel: (facts: {
    when: "reopen";
    row?: unknown;
    config?: unknown;
    machine?: Machine | null;
    record?: { model?: string; landerBack?: number } | null;
  }) => string;
};

/** What chooseCommand and chooseMainCommand choose. */
export type Choice = {
  session: string;
  kind: string;
  topic: string;
  mode: "fresh" | "attach" | "resume";
  auto: boolean;
  managed: boolean;
  command: string;
  title?: string;
  headless?: true;
};

/**
 * orchestrator: a prd session's model (orchestratorModelFor), plannerModel: a planner's
 * (plannerModelFor); neither given, what agent roles says for the record.
 */
export function chooseCommand({
  dir,
  branch,
  runThrough: statusAuto,
  record = null,
  wrapper = ownSessionSh,
  plannerModel = undefined,
  orchestrator = undefined,
  carryOn = false,
  headless = undefined,
  permissionMode = DEFAULT_PERMISSION_MODE,
  programModel = undefined,
}: {
  dir: string;
  branch: string;
  runThrough: boolean;
  record?: {
    auto?: boolean;
    managed?: boolean;
    rotating?: boolean;
    lander?: string;
    idleEnd?: unknown;
    model?: string;
    session?: string;
    headless?: unknown;
    sessionId?: string;
    configDir?: string;
    cli?: string;
    pid?: number;
  } | null;
  wrapper?: string;
  plannerModel?: string | undefined;
  orchestrator?: string | undefined;
  carryOn?: boolean;
  headless?: HeadlessFacts | undefined;
  permissionMode?: string;
  /** The model of a record on another program than the default one: its role's on the machine, else the record's. */
  programModel?: string | undefined;
}): Choice {
  const kindOf = branchKinds().kindOf(branch);
  const name = kindOf && kindOf !== "slice" ? branchKinds().nameOf(branch, kindOf) : null;
  if (!kindOf || !name)
    throw new Error(
      `${dir} is on ${branch || "no branch"}: only ${branchKinds().prefixes.prd}, ${branchKinds().prefixes.plan} and ${branchKinds().prefixes.hotfix} worktrees have sessions`,
    );
  const kind = kindOf as "prd" | "plan" | "hotfix";
  const topic = name;
  const session = `${kind}-${topic}`;
  const auto = statusAuto || record?.auto === true;
  const managed = record?.managed === true;
  const program = adapterFor(record);
  const other = program.id !== DEFAULT_PROGRAM;
  // The planner's and the orchestrator's are read with their row, by the caller.
  const given = { plan: plannerModel, prd: orchestrator, hotfix: undefined }[kind];
  const model = other
    ? (programModel ?? record?.model)
    : (given ??
      describe(kind, { when: "reopen", recorded: { provider: DEFAULT_PROGRAM, model: record?.model } }).model
        .claude);
  const words = shWords(program.startWords({ model, permissionMode, remote: session }));
  // The prompt script beside the wrapper: the tool's own, which the project doesn't have.
  const ps = sh(join(scriptLoops(wrapper), "prompt.sh"));
  const prompt =
    kind === "prd"
      ? `${ps} orchestrator ${sh(topic)} --resume${auto ? " --auto" : ""}`
      : kind === "hotfix"
        ? `${ps} hotfix ${sh(topic)}`
        : `${ps} plan ${sh(topic)}${auto ? " --auto" : ""}`;
  // A rotation cut short, a lander mark or an idle end (RISA-5242): never the old conversation.
  const freshOnly = !!record?.rotating || !!record?.lander || !!record?.idleEnd;
  const flags = `${auto ? " --auto" : ""}${managed ? " --managed" : ""}`;
  const cli = other ? ` --cli ${sh(program.id)}` : "";
  const asked = `${other ? `${AGENT_CLI_VAR}=${sh(program.id)} ` : ""}${prompt}`;
  if (!program.can.attach) {
    // A record with its thread resumes through headless.ts's resume (the runner's): a live driver
    // takes the prompt as input, a dead one is replaced by a driver resuming the thread. A rotation
    // cut short or a lander mark starts afresh when dead, as for any other.
    if (record?.sessionId && (headless?.live || !freshOnly))
      return {
        session,
        kind,
        topic,
        auto,
        managed,
        mode: "resume" as const,
        headless: true as const,
        // Its driver takes the prompt as input: the session is at work in its checkout.
        ...(headless?.live ? { live: true as const } : {}),
        command: `cd ${sh(dir)} && ${sh(wrapper)} ${session} --headless${cli} --resume${flags} -- ${carryOn && kind !== "hotfix" ? sh(carryOnPrompt(kind, topic)) : `"$(${asked})"`}`,
      };
    if (headless?.live)
      throw new Error(
        `open: ${session} is live on ${program.label}${record?.pid ? ` (pid ${record.pid})` : ""} with no thread to send input to`,
      );
    if (!model) throw new Error(`open: ${session} is a ${program.label} record with no model to start it on`);
    const text = carryOn ? `printf '%s\\n\\n' ${sh(carryOnPrompt(kind, topic))}; ${asked}` : asked;
    return {
      session,
      kind,
      topic,
      auto,
      managed,
      mode: "fresh" as const,
      headless: true as const,
      command: `cd ${sh(dir)} && ${sh(wrapper)} ${session}${flags} --headless${cli} -- ${words}"$(${text})"`,
    };
  }
  const base = { session, kind, topic, auto, managed };
  if (headless?.live) {
    if (!headless.attachLine) throw new Error(`open: ${session} is live headless, but has no attach line`);
    return { ...base, mode: "attach" as const, command: headless.attachLine };
  }
  const own =
    !freshOnly &&
    !!record?.sessionId &&
    !!headless?.transcript &&
    !!headless.configDir &&
    headless.configDir === record.configDir;
  if (own)
    return {
      ...base,
      mode: "resume" as const,
      headless: true as const,
      command: `cd ${sh(dir)} && ${sh(wrapper)} ${session} --headless${cli} --resume${flags} -- ${carryOn && kind !== "hotfix" ? sh(carryOnPrompt(kind, topic)) : `"$(${asked})"`}`,
    };
  return {
    ...base,
    mode: "fresh" as const,
    headless: true as const,
    command: `cd ${sh(dir)} && ${sh(wrapper)} ${session}${flags} --headless${cli} -- ${words}"$(${asked})"`,
  };
}

/**
 * A backlog, recovery, inbox, tender or coordinator session's command: always fresh, under its own
 * name; the main checkout on its recorded model, or the inbox's own directory
 * on the inbox command's model. The tender: the main checkout, Remote Control name
 * `tender`, on ENV's RISA_TENDER_MODEL (default sonnet), whatever its record says.
 * The coordinator: the main checkout, Remote Control name `coordinator (<PROJECT>)`
 * (PROJECT: risa.json's name, default the main checkout's folder name), on opus,
 * whatever its record says. Both start `--alone start` (RISA-2123): a second start of
 * either exits 3 while the name is live or already starting.
 * The tender alone carries `--tools TENDERTOOLS` (machine.json's `sessions.tenderTools`) when set.
 * The main backlog session (backlog) comes back under a new captain's name
 * (captain.ts: CAPTAIN, else one unlike its record's remote), which is also
 * its `title`; every other one keeps its recorded Remote Control name.
 */
export function chooseMainCommand({
  name,
  main,
  record,
  wrapper = ownSessionSh,
  inboxDir,
  captain,
  env = process.env,
  permissionMode = DEFAULT_PERMISSION_MODE,
  project = basename(main),
  tenderTools = null,
}: {
  name: string;
  main: string;
  record: {
    kind?: string;
    role?: string;
    interactive?: boolean;
    managed?: boolean;
    model?: string;
    remote?: string;
    dir?: string;
    cli?: string;
  };
  wrapper?: string;
  inboxDir?: string;
  captain?: string;
  env?: NodeJS.ProcessEnv;
  permissionMode?: string;
  project?: string;
  tenderTools?: string | null;
}): Choice {
  const kind = record.kind ?? "";
  const asks = MAIN_PROMPTS[kind];
  if (!asks)
    throw new Error(
      `open: ${name} is a ${kind || "kindless"} record, not a backlog, recovery or inbox one, nor the tender or the coordinator`,
    );
  // A backlog-kind session's own role: a researcher comes back as one. A task is its brief, which no record keeps.
  const role = kind === "backlog" && record.role ? record.role : null;
  if (role === "task")
    throw new Error(
      `open: ${name} is a task, which is its brief and never comes back: request it again (${toolCmd.prd} session request task ${topicOfName(name, kind) ?? "<name>"} --brief <file>)`,
    );
  const managed = record.managed === true;
  if (kind === "inbox")
    return {
      session: name,
      kind,
      topic: "",
      mode: "fresh" as const,
      auto: false,
      managed,
      headless: true as const,
      command:
        `cd ${sh(main)} && ${sh(resolve(scriptLoops(wrapper), "..", "bin", "risa"))} --no-pin inbox --dir ${sh(inboxDir ?? inboxDirOf(record))}` +
        `${managed ? " --managed" : ""} --headless`,
    };
  // It stays on its record's program (program-choice.ts): one on another than the default one opens again
  // there, on its recorded model, its prompt rendered for that program. The inbox, above, follows its
  // setting's model at every start (the inbox arm).
  const { program, gets, model } = keptStart(kind, record, { env, tools: tenderTools });
  const other = program.id !== DEFAULT_PROGRAM;
  const tender = kind === "tender";
  const coordinator = kind === COORDINATOR;
  const only = gets.tools[DEFAULT_PROGRAM]?.only;
  if (other && !model)
    throw new Error(`open: ${name} is a ${program.label} record with no model to start it on`);
  const cli = other ? ` --cli ${sh(program.id)}` : "";
  const forProgram = other ? `${AGENT_CLI_VAR}=${sh(program.id)} ` : "";
  const captained = kind === "backlog" && name === CAPTAIN_SESSION;
  const remote = tender
    ? TENDER
    : coordinator
      ? `${COORDINATOR} (${project})`
      : captained
        ? (captain ?? pickCaptain(record.remote))
        : record.remote || name;
  // An extra backlog session's or a researcher's own name and its mark, which a reopening keeps.
  const own = kind === "backlog" ? topicOfName(name, kind) : null;
  const mark = own && record.interactive === true ? " --interactive" : "";
  const words = own ? `${role ?? `${asks} --name`} ${sh(own)}${mark}` : asks;
  return {
    session: name,
    ...(captained ? { title: remote } : {}),
    kind,
    topic: "",
    mode: "fresh" as const,
    auto: false,
    managed,
    headless: true as const,
    command:
      `cd ${sh(main)} && ${sh(wrapper)} ${sh(name)} --kind ${kind}${role ? ` --role ${sh(role)}` : ""}${mark}${managed ? " --managed" : ""}${tender || coordinator ? " --alone start" : ""} --headless${cli} -- ` +
      `${shWords(program.startWords({ model, permissionMode, only, remote }))}"$(${captained ? `RISA_CAPTAIN=${sh(remote)} ` : ""}${forProgram}${sh(join(scriptLoops(wrapper), "prompt.sh"))} ${words})"`,
  };
}

/** Refuses a session that is still running: a second one would fight it for its name and checkout. */
function refuseLive(name: string, r: SessionRecord | null) {
  if (r && recordLive(r)) throw new Error(`open: ${name} is already live (pid ${r.pid})`);
}

/**
 * Refuses a session whose wrapper is still starting (session.sh's start claim, RISA-1961): its
 * record shows nothing live until claude is exec'd, which a stalled wrapper may take minutes to reach.
 */
export function refusePending(name: string, sessions: string, pending = pendingPid) {
  const pid = pending(sessions, name);
  if (pid)
    throw new Error(
      `open: ${name} is already starting (its session.sh, pid ${pid}, hasn't started claude yet)`,
    );
}

/** Reads a main-checkout session's record and chooses. */
export function chooseMainFor(
  name: string,
  main: string,
  sessions = process.env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions"),
) {
  refusePending(name, sessions);
  const record = readRecord(sessions, name);
  if (!record || !MAIN_PROMPTS[record.kind ?? ""])
    throw new Error(
      `open: no worktree ${name}, and no recorded backlog, recovery, inbox, tender or coordinator session of that name`,
    );
  refuseLive(name, record);
  // The coordinator's Remote Control name carries the project's name (risa.json's, else the folder's).
  const file = record.kind === COORDINATOR ? configIn(main) : null;
  const project = file ? loadConfig({ path: file }).config.name : undefined;
  const machine = loadMachineConfig();
  return chooseMainCommand({
    name,
    main,
    record,
    permissionMode: permissionModeOf(machine),
    tenderTools: tenderToolsOf(machine),
    ...(project ? { project } : {}),
  });
}

/** The project's config in MAIN, else ENV's (loadConfig), else null. */
function configOrNull(main: string, env: NodeJS.ProcessEnv) {
  try {
    const file = configIn(main);
    return loadConfig(file ? { path: file, env } : { env }).config;
  } catch (e) {
    console.error(
      `open-session: the project config didn't load: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}

/** ROW's flags but `lander`, as the backlog prints them; none for a row that didn't read. */
function otherFlags(row: unknown): string[] {
  const flags = row && typeof row === "object" ? (row as { flags?: unknown }).flags : null;
  return Array.isArray(flags) ? flags.map(String).filter((f) => !/^lander\b/.test(f)) : [];
}

/**
 * The model TOPIC's orchestrator reopens on (build/lander-model.ts, RISA-1884). The row is read
 * (ROW) only when the answer can depend on it: never for a record with `landerBack`. Its flags
 * may name the model (RISA-5141), so no setting spares the read; with neither `lander.model` nor
 * the machine's `sessions.landerModel` set, its `lander` flag doesn't count. A read that throws
 * gives the answer of a row with no flags: the record's model, else opus.
 * config and machine default to the project's and the machine's.
 */
export function orchestratorModelFor(
  topic: string,
  main: string,
  record: { model?: string; landerBack?: number } | null,
  {
    config,
    machine,
    row: readRow,
    orchestratorModel,
    env = process.env,
  }: Pick<OpenFacts, "row" | "orchestratorModel"> & {
    config?: Record<string, any> | null;
    machine?: Machine | null;
    env?: NodeJS.ProcessEnv;
  },
) {
  if (record?.landerBack != null) return orchestratorModel({ when: "reopen", record });
  const cfg = config === undefined ? configOrNull(main, env) : config;
  let mach = machine;
  if (mach === undefined)
    try {
      mach = loadMachineConfig({ env });
    } catch (e) {
      console.error(
        `open-session: the machine config didn't load: ${e instanceof Error ? e.message : String(e)}`,
      );
      mach = null;
    }
  let row = null;
  try {
    if (cfg) row = readRow(topic, main, { config: cfg, env });
  } catch (e) {
    console.error(
      `open-session: ${topic}'s registry row didn't read: ${e instanceof Error ? e.message : String(e)}`,
    );
    row = null;
  }
  // With neither key set a lander row is as any other here: its record's model counts, as before.
  if (!cfg?.lander?.model && !landerModelOf(mach)) row = { flags: otherFlags(row) };
  return orchestratorModel({ when: "reopen", row, config: cfg, machine: mach, record });
}

/** The main checkout of DIR's repository: its first worktree. */
const mainOf = (dir: string) =>
  execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

/**
 * A headless record's facts (HeadlessFacts): live by its pid; the folder its kind
 * now gets (host.ts); its sessionId's transcript under that folder's projects
 * (PROJECTS when given, the tests' stand-in); a live one's attach line from headless.ts.
 */
function headlessFacts(
  name: string,
  record: (SessionRecord & { sessionId?: string; dir?: string }) | null,
  dir: string,
  kind: string,
  main: string | null,
  sessions: string,
  projects: string | undefined,
): HeadlessFacts {
  const live = !!record && isHeadless(record) && recordLive(record);
  // The folder its next launch gets, its record's own account first; read, never refused: under a fleet lock on
  // an account this machine doesn't list a live one is still attached to, and a launch does its own refusing.
  const account = typeof record?.account === "string" ? record.account : null;
  const choice = accountChoice({ main, pin: countsAs(kind).login, account });
  const env = accountEnv(process.env, choice?.dir);
  // A program without attach has no attach line (chooseCommand resumes it instead).
  const attachLine =
    live && adapterFor(record).can.attach
      ? execFileSync(
          process.execPath,
          [fileURLToPath(new URL("./headless.ts", import.meta.url)), "attach-line", name],
          {
            encoding: "utf8",
            env: { ...process.env, RISA_SESSIONS_DIR: sessions },
          },
        ).trim()
      : undefined;
  const id = record?.sessionId;
  const transcript = !!id && logs().has(projects ?? logs().root(env), record?.dir || dir, id);
  return { live, configDir: accountsProgram().account.home(env), transcript, attachLine };
}

/**
 * The branch a worktree's session reads as: BRANCH (`git branch --show-current`), or for a
 * detached `.loops/plan-<topic>` checkout (a store topic's planner, no branch) plan/<topic>,
 * as scheduling/pick-holds.ts worktreeOf reads it. Anything else detached stays "" (no session).
 */
export function sessionBranch(dir: string, branch: string) {
  if (branch) return branch;
  const name = basename(dir);
  const topic = basename(dirname(dir)) === ".loops" ? topicOfName(name, "plan") : null;
  return topic ? branchKinds().branch("plan", topic) : "";
}

/** The model a session of KIND on PROVIDER, not the default program, opens again on: its role's on MACHINE, else the one RECORDED. */
const programModelOf = (
  provider: string,
  kind: string,
  machine: Machine | null,
  recorded: string | undefined,
) =>
  describe(kind, {
    when: "reopen",
    machine: programFor({ role: countsAs(kind).machine, recorded: { cli: provider }, machine }),
    recorded: { provider, model: recorded },
  }).model[provider];

/** Reads the worktree's facts (branch, transcript, session record), takes the rest of FACTS, and chooses. */
export function chooseFor(
  dir: string,
  facts: OpenFacts,
  projects: string | undefined = undefined,
  sessions = process.env.RISA_SESSIONS_DIR || join(dirname(dir), ".sessions"),
  { carryOn = false } = {},
) {
  const branch = sessionBranch(
    dir,
    execFileSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8" }).trim(),
  );
  const kind = branch.split("/")[0];
  const topic = branch.replace(/^(prd|plan|hotfix)\//, "");
  // The claim before the record: a wrapper writes its record before it drops its claim, so a
  // start that is past its claim by now is on record when it's read below.
  if (["prd", "plan", "hotfix"].includes(kind)) refusePending(`${kind}-${topic}`, sessions);
  const record = ["prd", "plan", "hotfix"].includes(kind) ? readRecord(sessions, `${kind}-${topic}`) : null;
  // A live session of the worktree is refused (a live headless one is attached to instead): a
  // second orchestrator or planner on one worktree would start its slices again (RISA-2022).
  if (["prd", "plan", "hotfix"].includes(kind) && !isHeadless(record)) refuseLive(`${kind}-${topic}`, record);
  const main = mainOf(dir);
  const machine = loadMachineConfig();
  return chooseCommand({
    dir,
    branch,
    runThrough: facts.runsThrough(dir, topic),
    record,
    ...(kind === "plan" ? { plannerModel: facts.plannerModel(topic, main) } : {}),
    ...(kind === "prd" ? { orchestrator: orchestratorModelFor(topic, main, record, facts) } : {}),
    carryOn,
    permissionMode: permissionModeOf(machine),
    ...(programOf(record) !== DEFAULT_PROGRAM
      ? { programModel: programModelOf(programOf(record), kind, machine, record?.model) }
      : {}),
    headless: headlessFacts(`${kind}-${topic}`, record, dir, kind, main, sessions, projects),
  });
}
