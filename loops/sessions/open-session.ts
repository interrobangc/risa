// The session opener's choice (open-session.sh launches it): given a prd, plan
// or hotfix worktree, or a recorded backlog or recovery session, the command that brings its session back, started through
// session.sh so it is recorded (.loops/.sessions/<session>.json).
//
//   - a saved Claude conversation for that path (a transcript in the projects
//     folder of the Claude config folder that session's claude gets, host.ts):
//       cd <dir> && <this checkout>/loops/sessions/session.sh <session> [--auto] [--managed] -- [--model <m>] --permission-mode <p> --continue --remote-control <session>
//     A hotfix whose record carries its conversation's id (session.sh's
//     `session`) resumes that one: --resume <id> in place of --continue, since
//     one started from inside a backlog session is saved as that session's child,
//     which --continue doesn't pick though the folder has its transcript
//     (RISA-1186).
//   - otherwise a fresh session with the resume prompt:
//       prd:  cd <dir> && loops/sessions/session.sh prd-<topic> [--auto] [--managed] -- --model <orchestratorModelFor's> --permission-mode <p> --remote-control prd-<topic> \
//               "$(loops/prompt.sh orchestrator <topic> --resume [--auto])"
//       plan: cd <dir> && loops/sessions/session.sh plan-<topic> [--auto] [--managed] -- --model <opus, or fable for a `design-fable` row> --permission-mode <p> --remote-control plan-<topic> \
//               "$(loops/prompt.sh plan <topic> [--auto])"
//       hotfix: cd <dir> && loops/sessions/session.sh hotfix-<name> -- --model <recorded> --permission-mode <p> --remote-control hotfix-<name> \
//               "$(loops/prompt.sh hotfix <name>)"
//   - a backlog or recovery session, always fresh in the main checkout (it holds
//     many conversations, so --continue could resume the wrong one), on its
//     recorded model.
//   - the tender (the lane-keeping session, kind and name `tender`), always fresh
//     in the main checkout under the Remote Control name `tender`, on
//     RISA_TENDER_MODEL (default sonnet) whatever the record says:
//       cd <main> && <this checkout>/loops/sessions/session.sh tender --kind tender [--managed] --alone start -- --model <m> --permission-mode <p> [--tools <machine.json's sessions.tenderTools>] --remote-control tender "$(loops/prompt.sh tender)"
//   - the coordinator (the project's standing session, kind and name
//     `coordinator`), always fresh in the main checkout under the Remote Control
//     name `coordinator (<project>)` (risa.json's name), on opus whatever the record says:
//       cd <main> && <this checkout>/loops/sessions/session.sh coordinator --kind coordinator [--managed] --alone start -- --model opus --permission-mode <p> --remote-control 'coordinator (<project>)' "$(loops/prompt.sh coordinator)"
//     Both start --alone start (RISA-2123): two opens that pass the checks below at once (a
//     keep-alive or a release cycle's reopen racing a by-hand open, or the opener's tab retry)
//     start one session, the other's session.sh exiting 3 with nothing started. A rotation
//     never comes through here (rotate-into.sh runs session.sh itself), and backlog and
//     recovery sessions, which a rotation may open over a live record, go without it.
//   - the inbox session, always fresh through the launcher's `risa inbox` (which checks its
//     bare directory and gives it its settings), in its recorded directory, on
//     the inbox command's model (Sonnet at low effort) whatever the record says, so
//     a record from an older default never holds it there; --no-pin keeps this release:
//       cd <main> && <this checkout>/bin/risa --no-pin inbox --dir <dir> [--managed]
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
// permissionModeOf, RISA-1391), so a reopened session never takes whatever mode its
// tab inherits. session.sh adds the same to any start that names none.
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
// An orchestrator's model (orchestratorModelFor, dispatch/lander-model.ts, RISA-1884): opus for a record
// with `landerBack` (a wave handed back); else, when the project's `lander.model` or the machine's
// `sessions.landerModel` is set, its row's answer (read time-limited, as plannerModelFor reads a
// planner's: a `lander` row takes the keys); else, or when the row can't be read, the recorded
// model, else opus. With neither key set the row is never read.
//
// session.sh is named by absolute path from the checkout running the opener, so
// a worktree older than the wrapper (not yet synced with dev) still reopens.
//
// The session names stay prd-<topic> and plan-<topic>, so Remote Control still
// reaches them.
//
// A continued prd or plan session always gets a first message (carryOnPrompt), since
// a bare --continue sits idle at its prompt, or at a stale notification from before
// it stopped (RISA-1303): with --carry-on (the dispatcher's resume after a usage
// limit, dispatch/resume-decision.ts) the carry-on prompt, else the reopen line (reconcile with git
// and carry on). A fresh one has its resume prompt already; a hotfix gets none.
//
// A headless record (session.sh --headless, RISA-438; plan and prd only) is
// chosen for apart (headless.ts is the one file that runs claude's background
// commands, so its CLI gives the attach line and session.sh its resume mode):
//   - live: mode `attach`, the command `headless.ts attach-line <name>`'s line
//     (open-session.sh opens it in a tab, or prints it with --print);
//   - dead, not rotating, its configDir the folder the session now gets (the host
//     layer's choice for its kind) and a transcript of its sessionId under that
//     folder's projects: mode `resume`, its conversation woken headless with the
//     resume prompt (the carry-on prompt with --carry-on) as the only claude arg:
//       cd <dir> && <this checkout>/loops/sessions/session.sh <session> --headless --resume [--auto] [--managed] -- "<prompt>"
//   - dead otherwise (rotating, an account swap, no transcript): mode `fresh`,
//     the fresh command above with --headless (it keeps the resume prompt).
// Both headless launches carry `fallback`: today's fresh tab command, which the
// opener opens when the headless one fails.
//
// A Codex record (cli codex, codex-adapter-later-2) is never attached to and never resumed:
// Codex has neither. Live, it is refused, naming Codex. Dead, mode `fresh`, headless, on
// Codex with the role's model (sessions/agent-cli.ts codexModelOfKind, else the record's),
// the prompt rendered for Codex (RISA_AGENT_CLI=codex), the carry-on prompt on top with
// --carry-on; no `fallback`, since a Codex session has no tab to fall back to:
//   cd <dir> && <this checkout>/loops/sessions/session.sh <session> [--auto] [--managed] --headless --cli codex -- --model <m> "$([<carry-on>;] RISA_AGENT_CLI=codex loops/prompt.sh …)"
//
// CLI: node open-session.ts <worktree dir> [--carry-on]  → JSON {session, kind, topic, mode, auto, managed, command}
//      (the main backlog session's adds title: its captain, the tab's title and Remote Control name;
//      a headless launch adds headless: true and fallback)
//      node open-session.ts --main <name> <main checkout>   the same, for a backlog, recovery, inbox, tender or coordinator record
// Env: the Claude folders' stand-ins for tests (host.ts); RISA_INBOX_DIR (the inbox session's directory when its record has none;
// default ~/.risa/inbox); RISA_TENDER_MODEL (the tender's model, default sonnet); RISA_SESSIONS_DIR (default .sessions beside the worktree).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { scriptLoops } from "./release-script.ts";
import { isCodex, isHeadless } from "./headless.ts";
import { codexModelOfKind } from "./agent-cli.ts";
import { codeRead, fragmentText } from "../prompts/prompt-text.ts";
import { CAPTAIN_SESSION, pickCaptain } from "./captain.ts";
import { plannerModelFor } from "./planner-model.ts";
import { orchestratorModel } from "../dispatch/lander-model.ts";
import { backlogText } from "../../backlog/backlog-home.ts";
import { parseRegistry } from "../../backlog/registry.ts";
import { pendingPid, readRecord, recordLive } from "./sessions.ts";
import { runThrough } from "./rotate-facts.ts";
import type { SessionRecord } from "./sessions.ts";
import type { Machine } from "../config/machine.ts";
import { branchKinds, configIn, loadConfig, toolCmd } from "../config/config.ts";
import {
  DEFAULT_PERMISSION_MODE,
  landerModelOf,
  loadMachineConfig,
  permissionModeOf,
  tenderToolsOf,
} from "../config/machine.ts";
import {
  claudeChoiceFor,
  claudeEnv,
  claudeHome,
  claudeProjects,
  claudeState,
  folderTrusted,
  hasConversation,
  projectFolder,
  roleOfKind,
} from "../config/host.ts";

export { projectFolder };

/** The environment the claude of a session of KIND in MAIN's repo runs with (its config folder). */
const claudeEnvOf = (kind: string, main: string | null) =>
  claudeEnv(process.env, claudeChoiceFor({ main, role: roleOfKind(kind) }));

// Whether a plan's _Status_ records run-through: rotate-facts.ts's, light for rotate-into.sh (RISA-3719).
export { runThrough };

/** A word safe in a shell line as is, else single-quoted. */
const sh = (s: string) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The wrapper beside this file: the opener's own checkout, which every worktree may not have yet. */
const ownSessionSh = fileURLToPath(new URL("./session.sh", import.meta.url));

/** The model orchestrator, backlog and hotfix sessions start on when none is recorded (prd.sh's agent_model). */
const DEFAULT_MODEL = "opus";
/** The recorded sessions with no worktree of their own, and the prompt.sh role each opens with. */
const MAIN_PROMPTS: Record<string, string> = {
  backlog: "backlog",
  recovery: "recover",
  inbox: "inbox",
  tender: "tender",
  coordinator: "coordinator",
};

/** The tender's session and Remote Control name, and its model when RISA_TENDER_MODEL names none. */
const TENDER = "tender";
const TENDER_MODEL = "sonnet";
/** The coordinator's session name and model, whatever its record says. */
const COORDINATOR = "coordinator";
const COORDINATOR_MODEL = "opus";

/** The inbox session's directory: its record's, else RISA_INBOX_DIR, else ~/.risa/inbox (prd.sh's). */
export function inboxDirOf(record: { dir?: string } | null | undefined, env = process.env) {
  return record?.dir || env.RISA_INBOX_DIR || join(homedir(), ".risa", "inbox");
}

/**
 * Why the inbox session can't be opened unattended in DIR, or null when it can:
 * Claude Code asks once whether to trust a new folder, and its default answer
 * exits. Trusted is a saved conversation there (a session got past the
 * question), or Claude Code's config marking DIR or a folder above it accepted.
 * Both are only read.
 */
export function inboxUntrusted(
  dir: string,
  {
    projects = claudeProjects(claudeEnvOf("inbox", ownMain())),
    config = claudeState(claudeEnvOf("inbox", ownMain())),
  } = {},
) {
  const ask = `run \`${toolCmd.prd} inbox\` once by hand and accept the folder`;
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    return `its directory ${dir} doesn't exist yet: ${ask}`;
  }
  if (hasConversation(real, projects) || folderTrusted(real, config)) return null;
  return `its directory ${real} isn't trusted yet: ${ask}`;
}

/**
 * The first message of a continued prd or plan session: after a usage limit
 * (--carry-on, the default), else after any other reopen (a restart, a crash, a
 * closed tab), which also names whatever it was waiting on as stale. The words are
 * prompts/code-read/lines.md's, read when called.
 */
export function carryOnPrompt(
  kind: "prd" | "plan" | "hotfix",
  topic: string,
  { usageLimit = true }: { usageLimit?: boolean } = {},
) {
  return fragmentText("carry-on", codeRead("lines"), {
    values: new Map([
      ["topic", topic],
      ["prd", toolCmd.prd],
      ["branch", branchKinds().branch("prd", topic)],
    ]),
    on: new Set([...(usageLimit ? ["usage"] : []), ...(kind === "plan" ? ["plan"] : [])]),
  });
}

/** Whether RECORD is a headless session's: headless.ts's, the one copy (RISA-3103). */
export { isHeadless };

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

/** What chooseCommand and chooseMainCommand choose. */
export type Choice = {
  session: string;
  kind: string;
  topic: string;
  mode: "continue" | "fresh" | "attach" | "resume";
  auto: boolean;
  managed: boolean;
  command: string;
  title?: string;
  headless?: true;
  fallback?: string;
};

/** orchestrator: a prd session's model (orchestratorModelFor), else the record's, else opus */
export function chooseCommand({
  dir,
  branch,
  conversation,
  runThrough: statusAuto,
  record = null,
  wrapper = ownSessionSh,
  plannerModel = DEFAULT_MODEL,
  orchestrator = undefined,
  carryOn = false,
  headless = undefined,
  permissionMode = DEFAULT_PERMISSION_MODE,
  codexModel = undefined,
}: {
  dir: string;
  branch: string;
  conversation: boolean;
  runThrough: boolean;
  record?: {
    auto?: boolean;
    managed?: boolean;
    rotating?: boolean;
    lander?: string;
    model?: string;
    session?: string;
    headless?: unknown;
    sessionId?: string;
    configDir?: string;
    cli?: string;
    pid?: number;
  } | null;
  wrapper?: string;
  plannerModel?: string;
  orchestrator?: string | undefined;
  carryOn?: boolean;
  headless?: HeadlessFacts | undefined;
  permissionMode?: string;
  /** A Codex record's model: its role's (codexModelOfKind), else the record's. */
  codexModel?: string | undefined;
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
  // A hotfix or orchestrator keeps the model it was started on (prd.sh's default when none
  // is recorded, so a model-less orchestrator comes back on opus, not the account default).
  // A planner runs on its row's model, continued or fresh (opus, or Fable for a `design-fable` row).
  // An orchestrator on orchestratorModelFor's answer when given (a lander topic's keys).
  const model =
    kind === "plan"
      ? plannerModel
      : ((kind === "prd" ? orchestrator : undefined) ?? record?.model ?? DEFAULT_MODEL);
  const modelArg = `--model ${sh(model)} --permission-mode ${sh(permissionMode)} `;
  const wrap = `cd ${sh(dir)} && ${sh(wrapper)} ${session}${auto ? " --auto" : ""}${managed ? " --managed" : ""} -- `;
  // A hotfix resumes its own recorded conversation by id; any other, or one with none recorded, --continue.
  const resume = kind === "hotfix" && record?.session ? `--resume ${sh(record.session)}` : "--continue";
  // The prompt script beside the wrapper: the tool's own, which the project doesn't have.
  const ps = sh(join(scriptLoops(wrapper), "prompt.sh"));
  const prompt =
    kind === "prd"
      ? `${ps} orchestrator ${sh(topic)} --resume${auto ? " --auto" : ""}`
      : kind === "hotfix"
        ? `${ps} hotfix ${sh(topic)}`
        : `${ps} plan ${sh(topic)}${auto ? " --auto" : ""}`;
  const fresh = `${wrap}${modelArg}--remote-control ${session} "$(${prompt})"`;
  // A rotation cut short, or a lander mark: never the old conversation.
  const freshOnly = !!record?.rotating || !!record?.lander;
  if (kind !== "hotfix" && isCodex(record)) {
    // Codex has no attach and no resume: a live run is left to run, a dead one starts afresh.
    if (headless?.live)
      throw new Error(
        `open: ${session} is already live on Codex${record?.pid ? ` (pid ${record.pid})` : ""}, which has no attach: its run carries on headless, and a stopped one restarts fresh`,
      );
    const cmodel = codexModel ?? record?.model;
    if (!cmodel) throw new Error(`open: ${session} is a Codex record with no model to start it on`);
    const flags = `${auto ? " --auto" : ""}${managed ? " --managed" : ""}`;
    const codexPrompt = `RISA_AGENT_CLI=codex ${prompt}`;
    const text = carryOn
      ? `printf '%s\\n\\n' ${sh(carryOnPrompt(kind, topic))}; ${codexPrompt}`
      : codexPrompt;
    return {
      session,
      kind,
      topic,
      auto,
      managed,
      mode: "fresh" as const,
      headless: true as const,
      command: `cd ${sh(dir)} && ${sh(wrapper)} ${session}${flags} --headless --cli codex -- --model ${sh(cmodel)} "$(${text})"`,
    };
  }
  if (kind !== "hotfix" && isHeadless(record)) {
    const base = { session, kind, topic, auto, managed };
    if (headless?.live) {
      if (!headless.attachLine) throw new Error(`open: ${session} is live headless, but has no attach line`);
      return { ...base, mode: "attach" as const, command: headless.attachLine };
    }
    const flags = `${auto ? " --auto" : ""}${managed ? " --managed" : ""}`;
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
        command: `cd ${sh(dir)} && ${sh(wrapper)} ${session} --headless --resume${flags} -- ${carryOn ? sh(carryOnPrompt(kind, topic)) : `"$(${prompt})"`}`,
        fallback: fresh,
      };
    return {
      ...base,
      mode: "fresh" as const,
      headless: true as const,
      command: `cd ${sh(dir)} && ${sh(wrapper)} ${session}${flags} --headless -- ${modelArg}--remote-control ${session} "$(${prompt})"`,
      fallback: fresh,
    };
  }
  if (conversation && !freshOnly)
    return {
      session,
      kind,
      topic,
      mode: "continue",
      auto,
      managed,
      command: `${wrap}${modelArg}${resume} --remote-control ${session}${kind !== "hotfix" ? ` ${sh(carryOnPrompt(kind, topic, { usageLimit: carryOn }))}` : ""}`,
    };
  return { session, kind, topic, mode: "fresh", auto, managed, command: fresh };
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
 * its tab's `title`; every other one keeps its recorded Remote Control name.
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
  record: { kind?: string; managed?: boolean; model?: string; remote?: string; dir?: string };
  wrapper?: string;
  inboxDir?: string;
  captain?: string;
  env?: NodeJS.ProcessEnv;
  permissionMode?: string;
  project?: string;
  tenderTools?: string | null;
}): Choice {
  const kind = record.kind ?? "";
  const role = MAIN_PROMPTS[kind];
  if (!role)
    throw new Error(
      `open: ${name} is a ${kind || "kindless"} record, not a backlog, recovery or inbox one, nor the tender or the coordinator`,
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
      command:
        `cd ${sh(main)} && ${sh(resolve(scriptLoops(wrapper), "..", "bin", "risa"))} --no-pin inbox --dir ${sh(inboxDir ?? inboxDirOf(record))}` +
        `${managed ? " --managed" : ""}`,
    };
  const tender = kind === "tender";
  const coordinator = kind === COORDINATOR;
  const model = tender
    ? env.RISA_TENDER_MODEL || TENDER_MODEL
    : coordinator
      ? COORDINATOR_MODEL
      : (record.model ?? (kind === "recovery" ? null : DEFAULT_MODEL));
  const captained = kind === "backlog" && name === CAPTAIN_SESSION;
  const remote = tender
    ? TENDER
    : coordinator
      ? `${COORDINATOR} (${project})`
      : captained
        ? (captain ?? pickCaptain(record.remote))
        : record.remote || name;
  return {
    session: name,
    ...(captained ? { title: remote } : {}),
    kind,
    topic: "",
    mode: "fresh" as const,
    auto: false,
    managed,
    command:
      `cd ${sh(main)} && ${sh(wrapper)} ${sh(name)} --kind ${kind}${managed ? " --managed" : ""}${tender || coordinator ? " --alone start" : ""} -- ` +
      `${model ? `--model ${sh(model)} ` : ""}--permission-mode ${sh(permissionMode)} ${tender && tenderTools ? `--tools ${sh(tenderTools)} ` : ""}--remote-control ${sh(remote)} "$(${captained ? `RISA_CAPTAIN=${sh(remote)} ` : ""}${sh(join(scriptLoops(wrapper), "prompt.sh"))} ${role})"`,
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

/** The registry row of TOPIC in MAIN's backlog (backlog-home.ts, a hub read time-limited), else null. */
function registryRow(
  topic: string,
  main: string,
  { config, env }: { config: Record<string, any>; env: Record<string, string | undefined> },
) {
  const text = backlogText(config, main, { env });
  const registry = text === null ? null : parseRegistry(text);
  return registry?.format === "new" ? (registry.rows.find((r) => r.topic === topic) ?? null) : null;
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

/**
 * The model TOPIC's orchestrator reopens on (dispatch/lander-model.ts, RISA-1884). The row is read
 * (READROW) only when the answer can depend on it: never for a record with `landerBack`, never
 * when neither `lander.model` nor the machine's `sessions.landerModel` is set. A read that
 * throws gives today's answer: the record's model, else opus.
 * OPTS: config and machine default to the project's and the machine's.
 */
export function orchestratorModelFor(
  topic: string,
  main: string,
  record: { model?: string; landerBack?: number } | null,
  {
    config,
    machine,
    readRow = registryRow,
    env = process.env,
  }: {
    config?: Record<string, any> | null;
    machine?: Machine | null;
    readRow?: (
      topic: string,
      main: string,
      o: { config: Record<string, any>; env: NodeJS.ProcessEnv },
    ) => unknown;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  if (record?.landerBack != null) return orchestratorModel({ record });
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
  if (!cfg?.lander?.model && !landerModelOf(mach)) return orchestratorModel({ record });
  let row = null;
  try {
    if (cfg) row = readRow(topic, main, { config: cfg, env });
  } catch (e) {
    console.error(
      `open-session: ${topic}'s registry row didn't read: ${e instanceof Error ? e.message : String(e)}`,
    );
    row = null;
  }
  return orchestratorModel({ row, config: cfg, machine: mach, record });
}

/** The main checkout of DIR's repository: its first worktree. */
const mainOf = (dir: string) =>
  execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

/** The main checkout of the repo this opener is in, or null. */
const ownMain = () => {
  try {
    return mainOf(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // fallback: an opener outside a git repo has no main checkout
    return null;
  }
};

/**
 * A headless record's facts (HeadlessFacts): live by its pid; the folder its kind
 * now gets (host.ts); its sessionId's transcript under that folder's projects
 * (PROJECTS when given, the tests' stand-in); a live one's attach line from headless.ts.
 */
function headlessFacts(
  name: string,
  record: SessionRecord & { sessionId?: string; dir?: string },
  dir: string,
  kind: string,
  main: string | null,
  sessions: string,
  projects: string | undefined,
): HeadlessFacts {
  const live = recordLive(record);
  const env = claudeEnvOf(kind, main);
  // A Codex run has no attach line (chooseCommand refuses it live).
  const attachLine =
    live && !isCodex(record)
      ? execFileSync(
          process.execPath,
          [fileURLToPath(new URL("./headless.ts", import.meta.url)), "attach-line", name],
          {
            encoding: "utf8",
            env: { ...process.env, RISA_SESSIONS_DIR: sessions },
          },
        ).trim()
      : undefined;
  const id = record.sessionId;
  const transcript =
    !!id &&
    existsSync(join(projects ?? claudeProjects(env), projectFolder(record.dir || dir), `${id}.jsonl`));
  return { live, configDir: claudeHome(env), transcript, attachLine };
}

/**
 * The branch a worktree's session reads as: BRANCH (`git branch --show-current`), or for a
 * detached `.loops/plan-<topic>` checkout (a store topic's planner, no branch) plan/<topic>,
 * as dispatch/dispatch-pick.ts worktreeOf reads it. Anything else detached stays "" (no session).
 */
export function sessionBranch(dir: string, branch: string) {
  if (branch) return branch;
  const name = basename(dir);
  const topic = basename(dirname(dir)) === ".loops" && name.startsWith("plan-") ? name.slice(5) : "";
  return topic ? branchKinds().branch("plan", topic) : "";
}

/** Reads the worktree's facts (branch, transcript, plan, session record) and chooses. */
export function chooseFor(
  dir: string,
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
  const plan = join(dir, "plans", `${topic}-plan.md`);
  // The claim before the record: a wrapper writes its record before it drops its claim, so a
  // start that is past its claim by now is on record when it's read below.
  if (["prd", "plan", "hotfix"].includes(kind)) refusePending(`${kind}-${topic}`, sessions);
  const record = ["prd", "plan", "hotfix"].includes(kind) ? readRecord(sessions, `${kind}-${topic}`) : null;
  // A live session of the worktree is refused (a live headless one is attached to instead): a
  // second orchestrator or planner on one worktree would start its slices again (RISA-2022).
  if (["prd", "plan", "hotfix"].includes(kind) && !(kind !== "hotfix" && isHeadless(record)))
    refuseLive(`${kind}-${topic}`, record);
  const main = mainOf(dir);
  const machine = loadMachineConfig();
  return chooseCommand({
    dir,
    branch,
    conversation: hasConversation(dir, projects ?? claudeProjects(claudeEnvOf(kind, main))),
    runThrough: existsSync(plan) && runThrough(readFileSync(plan, "utf8")),
    record,
    plannerModel: kind === "plan" ? plannerModelFor(topic, main) : DEFAULT_MODEL,
    ...(kind === "prd" ? { orchestrator: orchestratorModelFor(topic, main, record) } : {}),
    carryOn,
    permissionMode: permissionModeOf(machine),
    ...(isCodex(record) ? { codexModel: codexModelOfKind(kind, machine, record?.model) } : {}),
    headless:
      kind !== "hotfix" && isHeadless(record)
        ? headlessFacts(`${kind}-${topic}`, record as any, dir, kind, main, sessions, projects)
        : undefined,
  });
}

if (isMain(import.meta.url)) {
  const dir = process.argv[2];
  const onMain = dir === "--main";
  const carryOn = !onMain && process.argv[3] === "--carry-on";
  if (!dir || (onMain && !(process.argv[3] && process.argv[4])) || (!onMain && process.argv[3] && !carryOn)) {
    console.error("usage: open-session.ts <worktree dir> [--carry-on] | --main <name> <main checkout>");
    process.exit(2);
  }
  try {
    console.log(
      JSON.stringify(
        onMain
          ? chooseMainFor(process.argv[3], process.argv[4])
          : chooseFor(dir, undefined, undefined, { carryOn }),
      ),
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
