// The session opener's choice (open-session.sh launches it): given a prd, plan
// or hotfix worktree, or a recorded backlog or recovery session, the command that brings its session back, started through
// session.sh so it is recorded (.loops/.sessions/<session>.json).
//
//   - a saved Claude conversation for that path (a transcript in the projects
//     folder of the Claude config folder that session's claude gets, host.mjs):
//       cd <dir> && <this checkout>/loops/session.sh <session> [--auto] [--managed] -- [--model <m>] --permission-mode <p> --continue --remote-control <session>
//     A hotfix whose record carries its conversation's id (session.sh's
//     `session`) resumes that one: --resume <id> in place of --continue, since
//     one started from inside a backlog session is saved as that session's child,
//     which --continue doesn't pick though the folder has its transcript
//     (RISA-1186).
//   - otherwise a fresh session with the resume prompt:
//       prd:  cd <dir> && loops/session.sh prd-<topic> [--auto] [--managed] -- --model <orchestratorModelFor's> --permission-mode <p> --remote-control prd-<topic> \
//               "$(loops/prompt.sh orchestrator <topic> --resume [--auto])"
//       plan: cd <dir> && loops/session.sh plan-<topic> [--auto] [--managed] -- --model <opus, or fable for a `design-fable` row> --permission-mode <p> --remote-control plan-<topic> \
//               "$(loops/prompt.sh plan <topic> [--auto])"
//       hotfix: cd <dir> && loops/session.sh hotfix-<name> -- --model <recorded> --permission-mode <p> --remote-control hotfix-<name> \
//               "$(loops/prompt.sh hotfix <name>)"
//   - a backlog or recovery session, always fresh in the main checkout (it holds
//     many conversations, so --continue could resume the wrong one), on its
//     recorded model.
//   - the tender (the lane-keeping session, kind and name `tender`), always fresh
//     in the main checkout under the Remote Control name `tender`, on
//     RISA_TENDER_MODEL (default sonnet) whatever the record says:
//       cd <main> && <this checkout>/loops/session.sh tender --kind tender [--managed] -- --model <m> --permission-mode <p> --remote-control tender "$(loops/prompt.sh tender)"
//   - the coordinator (the project's standing session, kind and name
//     `coordinator`), always fresh in the main checkout under the Remote Control
//     name `coordinator (<project>)` (risa.json's name), on opus whatever the record says:
//       cd <main> && <this checkout>/loops/session.sh coordinator --kind coordinator [--managed] -- --model opus --permission-mode <p> --remote-control 'coordinator (<project>)' "$(loops/prompt.sh coordinator)"
//   - the inbox session, always fresh through `prd.sh inbox` (which checks its
//     bare directory and gives it its settings), in its recorded directory, on
//     prd.sh's inbox model (Sonnet at low effort) whatever the record says, so
//     a record from an older default never holds it there:
//       cd <main> && <this checkout>/loops/prd.sh inbox --dir <dir> [--managed]
//
// A session whose session.sh is still starting (its start claim, sessions.mjs pending,
// RISA-1961) is refused, whatever its kind: its record shows no live pid until the exec.
// A live one is refused too (a live headless one is attached to): a prd or plan session
// as much as the rest, so a resume and a fresh start never run two orchestrators on one
// worktree (RISA-2022).
//
// Every command but the inbox's (prd.sh inbox) and a headless resume (its saved
// options keep it) names its permission mode, --permission-mode <p> after the model:
// the machine config's sessions.permissionMode, default auto (machine.mjs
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
// chosen for apart (headless.mjs is the one file that runs claude's background
// commands, so its CLI gives the attach line and session.sh its resume mode):
//   - live: mode `attach`, the command `headless.mjs attach-line <name>`'s line
//     (open-session.sh opens it in a tab, or prints it with --print);
//   - dead, not rotating, its configDir the folder the session now gets (the host
//     layer's choice for its kind) and a transcript of its sessionId under that
//     folder's projects: mode `resume`, its conversation woken headless with the
//     resume prompt (the carry-on prompt with --carry-on) as the only claude arg:
//       cd <dir> && <this checkout>/loops/session.sh <session> --headless --resume [--auto] [--managed] -- "<prompt>"
//   - dead otherwise (rotating, an account swap, no transcript): mode `fresh`,
//     the fresh command above with --headless (it keeps the resume prompt).
// Both headless launches carry `fallback`: today's fresh tab command, which the
// opener opens when the headless one fails.
//
// Trust (RISA-2675): Claude Code asks whether to trust a folder it hasn't seen, and a git
// worktree isn't covered by its main checkout's answer, so a session opened in a new
// worktree sat on that dialog for hours. Before a launch in a Risa worktree of a configured
// project (the main checkout, or a folder in its .loops), the opener records the folder
// trusted (projects[<path>].hasTrustDialogAccepted) in the .claude.json of the account the
// session runs under (host.mjs claudeState): written atomically, other keys kept, never
// creating the file, and left alone when it already trusts the folder. An attach launches nothing.
//
// A backlog session's usual commands (`risa …` and read-only git) are allowed for that
// session only, by a launch flag (BACKLOG_ALLOWED, RISA-2678): no user settings file is
// written (RISA-1385: Risa adds no allow rule).
//
// CLI: node open-session.mjs <worktree dir> [--carry-on]  → JSON {session, kind, topic, mode, auto, managed, command}
//      (the main backlog session's adds title: its captain, the tab's title and Remote Control name;
//      a headless launch adds headless: true and fallback)
//      node open-session.mjs --main <name> <main checkout>   the same, for a backlog, recovery, inbox, tender or coordinator record
// Env: the Claude folders' stand-ins for tests (host.mjs); RISA_INBOX_DIR (the inbox session's directory when its record has none;
// default ~/.risa/inbox); RISA_TENDER_MODEL (the tender's model, default sonnet); RISA_SESSIONS_DIR (default .sessions beside the worktree).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { CAPTAIN_SESSION, pickCaptain } from "./captain.mjs";
import { plannerModelFor } from "./sessions/planner-model.ts";
import { orchestratorModel } from "./dispatch/lander-model.ts";
import { backlogText } from "../backlog/backlog-home.mjs";
import { parseRegistry } from "../backlog/registry.mjs";
import { isLive, pendingPid, processOf, readRecord } from "./sessions.mjs";
import { branchKinds, configIn, loadConfig, toolCmd } from "./config.mjs";
import { DEFAULT_PERMISSION_MODE, landerModelOf, loadMachineConfig, permissionModeOf } from "./machine.mjs";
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
} from "./host.mjs";

export { projectFolder };

/** The environment the claude of a session of KIND in MAIN's repo runs with (its config folder). */
const claudeEnvOf = (/** @type {string} */ kind, /** @type {string | null} */ main) =>
  claudeEnv(process.env, claudeChoiceFor({ main, role: roleOfKind(kind) }));

/** Whether a plan's _Status_ section records the run-through landing mode. */
export function runThrough(/** @type {string} */ planText) {
  const m = /^## Status[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(planText);
  if (!m) return false;
  return /landing mode:?\s*run (everything|it|all) through/i.test(m[1].replace(/[*_`]/g, ""));
}

/** A word safe in a shell line as is, else single-quoted. */
const sh = (/** @type {string} */ s) =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** The wrapper beside this file: the opener's own checkout, which every worktree may not have yet. */
const ownSessionSh = fileURLToPath(new URL("./session.sh", import.meta.url));

/** The model orchestrator, backlog and hotfix sessions start on when none is recorded (prd.sh's agent_model). */
const DEFAULT_MODEL = "opus";
/** The recorded sessions with no worktree of their own, and the prompt.sh role each opens with. */
const MAIN_PROMPTS = /** @type {Record<string, string>} */ ({
  backlog: "backlog",
  recovery: "recover",
  inbox: "inbox",
  tender: "tender",
  coordinator: "coordinator",
});

/**
 * A backlog session's allowed commands (claude --allowedTools, this session only, RISA-2678):
 * Risa's own and read-only git, which stopped it on permission prompts.
 */
export const BACKLOG_ALLOWED = /** @type {const} */ ([
  "Bash(risa:*)",
  "Bash(git status:*)",
  "Bash(git log:*)",
  "Bash(git diff:*)",
  "Bash(git show:*)",
  "Bash(git rev-parse:*)",
  "Bash(git ls-files:*)",
  "Bash(git merge-base:*)",
  "Bash(git worktree list:*)",
]);

/**
 * Records DIR trusted in STATE (an account's .claude.json, RISA-2675) when DIR is a Risa worktree
 * of a configured project: MAIN itself or a folder in MAIN's .loops, MAIN holding a project
 * config. Keeps every other key; writes beside the file and renames it over (atomic); never
 * creates the file; nothing when STATE already trusts DIR or a folder above it. Returns whether it wrote.
 * @param {string} dir @param {{ main: string | null, state: string }} at
 */
export function trustWorktree(dir, { main, state }) {
  if (!main) return false;
  let real, root;
  try {
    real = realpathSync(dir);
    root = realpathSync(main);
    if (!configIn(root)) return false;
  } catch {
    return false;
  }
  if (real !== root && dirname(real) !== join(root, ".loops")) return false;
  if (folderTrusted(real, state)) return false;
  /** @type {any} */
  let data;
  let mode;
  try {
    mode = statSync(state).mode & 0o777;
    data = JSON.parse(readFileSync(state, "utf8"));
  } catch {
    return false;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const projects = data.projects && typeof data.projects === "object" ? data.projects : {};
  data.projects = { ...projects, [real]: { ...projects[real], hasTrustDialogAccepted: true } };
  const tmp = `${state}.risa-${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
  renameSync(tmp, state);
  return true;
}

/** The tender's session and Remote Control name, and its model when RISA_TENDER_MODEL names none. */
const TENDER = "tender";
const TENDER_MODEL = "sonnet";
/** The coordinator's session name and model, whatever its record says. */
const COORDINATOR = "coordinator";
const COORDINATOR_MODEL = "opus";

/** The inbox session's directory: its record's, else RISA_INBOX_DIR, else ~/.risa/inbox (prd.sh's). */
export function inboxDirOf(/** @type {{ dir?: string } | null | undefined} */ record, env = process.env) {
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
  /** @type {string} */ dir,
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
 * closed tab), which also names whatever it was waiting on as stale. Pure.
 * @param {"prd" | "plan" | "hotfix"} kind @param {string} topic
 * @param {{ usageLimit?: boolean }} [why]
 */
export function carryOnPrompt(kind, topic, { usageLimit = true } = {}) {
  const head = usageLimit
    ? "This session stopped on a usage limit, and the limit has now reset."
    : "This session was reopened after it stopped (a restart, a crash or a closed tab). Any background command, job or notification from before is stale: do not wait on it.";
  if (kind === "plan")
    return `${head} Check what you had written against git (git status, git log), then carry on with the plan for ${topic} where you left off.`;
  return `${head} If \`${toolCmd.prd} land\` was cut off, run \`${toolCmd.prd} land --resume <branch>\` first. Reconcile your plan's _Status_ with git (slice worktrees, slice branches ahead of ${branchKinds().branch("prd", topic)}, merges already in), respawn any slice agents that stopped (\`${toolCmd.prd} prompt slice ${topic} <n> --continue\`), and carry on in your recorded landing mode.`;
}

/** Whether RECORD is a headless session's (session.sh --headless writes the string "true"). */
export const isHeadless = (/** @type {{ headless?: unknown } | null | undefined} */ record) =>
  record?.headless === true || record?.headless === "true";

/**
 * A headless record's facts: whether its session is live, the config folder the
 * session would now get, and whether that folder has its conversation's transcript.
 * @typedef {{ live: boolean, configDir: string | null, transcript: boolean, attachLine?: string }} HeadlessFacts
 */

/**
 * @param {{ dir: string, branch: string, conversation: boolean, runThrough: boolean,
 *   record?: { auto?: boolean, managed?: boolean, rotating?: boolean, lander?: string, model?: string, session?: string,
 *     headless?: unknown, sessionId?: string, configDir?: string } | null, wrapper?: string,
 *   plannerModel?: string, orchestrator?: string, carryOn?: boolean, headless?: HeadlessFacts,
 *   permissionMode?: string }} w
 *   orchestrator: a prd session's model (orchestratorModelFor), else the record's, else opus
 * @returns {{ session: string, kind: "prd" | "plan" | "hotfix", topic: string,
 *   mode: "continue" | "fresh" | "attach" | "resume", auto: boolean, managed: boolean, command: string,
 *   headless?: true, fallback?: string }}
 */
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
}) {
  const kindOf = branchKinds().kindOf(branch);
  const name = kindOf && kindOf !== "slice" ? branchKinds().nameOf(branch, kindOf) : null;
  if (!kindOf || !name)
    throw new Error(
      `${dir} is on ${branch || "no branch"}: only ${branchKinds().prefixes.prd}, ${branchKinds().prefixes.plan} and ${branchKinds().prefixes.hotfix} worktrees have sessions`,
    );
  const kind = /** @type {"prd" | "plan" | "hotfix"} */ (kindOf);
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
  const ps = sh(join(dirname(wrapper), "prompt.sh"));
  const prompt =
    kind === "prd"
      ? `${ps} orchestrator ${sh(topic)} --resume${auto ? " --auto" : ""}`
      : kind === "hotfix"
        ? `${ps} hotfix ${sh(topic)}`
        : `${ps} plan ${sh(topic)}${auto ? " --auto" : ""}`;
  const fresh = `${wrap}${modelArg}--remote-control ${session} "$(${prompt})"`;
  // A rotation cut short, or a lander mark: never the old conversation.
  const freshOnly = !!record?.rotating || !!record?.lander;
  if (kind !== "hotfix" && isHeadless(record)) {
    const base = { session, kind, topic, auto, managed };
    if (headless?.live) {
      if (!headless.attachLine) throw new Error(`open: ${session} is live headless, but has no attach line`);
      return { ...base, mode: /** @type {const} */ ("attach"), command: headless.attachLine };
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
        mode: /** @type {const} */ ("resume"),
        headless: /** @type {const} */ (true),
        command: `cd ${sh(dir)} && ${sh(wrapper)} ${session} --headless --resume${flags} -- ${carryOn ? sh(carryOnPrompt(kind, topic)) : `"$(${prompt})"`}`,
        fallback: fresh,
      };
    return {
      ...base,
      mode: /** @type {const} */ ("fresh"),
      headless: /** @type {const} */ (true),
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
 * on prd.sh's inbox model. The tender: the main checkout, Remote Control name
 * `tender`, on ENV's RISA_TENDER_MODEL (default sonnet), whatever its record says.
 * The coordinator: the main checkout, Remote Control name `coordinator (<PROJECT>)`
 * (PROJECT: risa.json's name, default the main checkout's folder name), on opus,
 * whatever its record says.
 * The main backlog session (backlog) comes back under a new captain's name
 * (captain.mjs: CAPTAIN, else one unlike its record's remote), which is also
 * its tab's `title`; every other one keeps its recorded Remote Control name.
 * @param {{ name: string, main: string,
 *   record: { kind?: string, managed?: boolean, model?: string, remote?: string, dir?: string },
 *   wrapper?: string, inboxDir?: string, captain?: string, env?: NodeJS.ProcessEnv,
 *   permissionMode?: string, project?: string }} s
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
}) {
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
      mode: /** @type {const} */ ("fresh"),
      auto: false,
      managed,
      command:
        `cd ${sh(main)} && ${sh(join(dirname(wrapper), "prd.sh"))} inbox --dir ${sh(inboxDir ?? inboxDirOf(record))}` +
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
    mode: /** @type {const} */ ("fresh"),
    auto: false,
    managed,
    command:
      `cd ${sh(main)} && ${sh(wrapper)} ${sh(name)} --kind ${kind}${managed ? " --managed" : ""} -- ` +
      `${kind === "backlog" ? `--allowedTools ${BACKLOG_ALLOWED.map(sh).join(" ")} ` : ""}` +
      `${model ? `--model ${sh(model)} ` : ""}--permission-mode ${sh(permissionMode)} --remote-control ${sh(remote)} "$(${captained ? `RISA_CAPTAIN=${sh(remote)} ` : ""}${sh(join(dirname(wrapper), "prompt.sh"))} ${role})"`,
  };
}

/** Refuses a session that is still running: a second one would fight it for its name and checkout. */
function refuseLive(
  /** @type {string} */ name,
  /** @type {import("./sessions.mjs").SessionRecord | null} */ r,
) {
  if (r && isLive(r, processOf(r.pid ?? 0))) throw new Error(`open: ${name} is already live (pid ${r.pid})`);
}

/**
 * Refuses a session whose wrapper is still starting (session.sh's start claim, RISA-1961): its
 * record shows nothing live until claude is exec'd, which a stalled wrapper may take minutes to reach.
 */
export function refusePending(
  /** @type {string} */ name,
  /** @type {string} */ sessions,
  pending = pendingPid,
) {
  const pid = pending(sessions, name);
  if (pid)
    throw new Error(
      `open: ${name} is already starting (its session.sh, pid ${pid}, hasn't started claude yet)`,
    );
}

/** Reads a main-checkout session's record and chooses. */
export function chooseMainFor(
  /** @type {string} */ name,
  /** @type {string} */ main,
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
  if (record.kind !== "inbox")
    trustWorktree(main, { main, state: claudeState(claudeEnvOf(record.kind ?? "", main)) });
  return chooseMainCommand({
    name,
    main,
    record,
    permissionMode: permissionModeOf(loadMachineConfig()),
    ...(project ? { project } : {}),
  });
}

/** The registry row of TOPIC in MAIN's backlog (backlog-home.mjs, a hub read time-limited), else null. */
function registryRow(
  /** @type {string} */ topic,
  /** @type {string} */ main,
  /** @type {{ config: Record<string, any>, env: Record<string, string | undefined> }} */ { config, env },
) {
  const text = backlogText(config, main, { env });
  const registry = text === null ? null : parseRegistry(text);
  return registry?.format === "new" ? (registry.rows.find((r) => r.topic === topic) ?? null) : null;
}

/** The project's config in MAIN, else ENV's (loadConfig), else null. */
function configOrNull(/** @type {string} */ main, /** @type {NodeJS.ProcessEnv} */ env) {
  try {
    const file = configIn(main);
    return loadConfig(file ? { path: file, env } : { env }).config;
  } catch {
    return null;
  }
}

/**
 * The model TOPIC's orchestrator reopens on (dispatch/lander-model.ts, RISA-1884). The row is read
 * (READROW) only when the answer can depend on it: never for a record with `landerBack`, never
 * when neither `lander.model` nor the machine's `sessions.landerModel` is set. A read that
 * throws gives today's answer: the record's model, else opus.
 * @param {string} topic @param {string} main
 * @param {{ model?: string, landerBack?: number } | null} record
 * @param {{ config?: Record<string, any> | null, machine?: import("./machine.mjs").Machine | null,
 *   readRow?: (topic: string, main: string, o: { config: Record<string, any>, env: NodeJS.ProcessEnv }) => unknown,
 *   env?: NodeJS.ProcessEnv }} [opts] config and machine: default the project's and the machine's
 */
export function orchestratorModelFor(
  topic,
  main,
  record,
  { config, machine, readRow = registryRow, env = process.env } = {},
) {
  if (record?.landerBack != null) return orchestratorModel({ record });
  const cfg = config === undefined ? configOrNull(main, env) : config;
  let mach = machine;
  if (mach === undefined)
    try {
      mach = loadMachineConfig({ env });
    } catch {
      mach = null;
    }
  if (!cfg?.lander?.model && !landerModelOf(mach)) return orchestratorModel({ record });
  let row = null;
  try {
    if (cfg) row = readRow(topic, main, { config: cfg, env });
  } catch {
    row = null;
  }
  return orchestratorModel({ row, config: cfg, machine: mach, record });
}

/** The main checkout of DIR's repository: its first worktree. */
const mainOf = (/** @type {string} */ dir) =>
  execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

/** The main checkout of the repo this opener is in, or null. */
const ownMain = () => {
  try {
    return mainOf(dirname(fileURLToPath(import.meta.url)));
  } catch {
    return null;
  }
};

/**
 * A headless record's facts (HeadlessFacts): live by its pid; the folder its kind
 * now gets (host.mjs); its sessionId's transcript under that folder's projects
 * (PROJECTS when given, the tests' stand-in); a live one's attach line from headless.mjs.
 */
function headlessFacts(
  /** @type {string} */ name,
  /** @type {import("./sessions.mjs").SessionRecord & { sessionId?: string, dir?: string }} */ record,
  /** @type {string} */ dir,
  /** @type {string} */ kind,
  /** @type {string | null} */ main,
  /** @type {string} */ sessions,
  /** @type {string | undefined} */ projects,
) {
  const live = isLive(record, processOf(record.pid ?? 0));
  const env = claudeEnvOf(kind, main);
  const attachLine = live
    ? execFileSync(
        process.execPath,
        [fileURLToPath(new URL("./headless.mjs", import.meta.url)), "attach-line", name],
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
 * as dispatch/dispatch-pick.mjs worktreeOf reads it. Anything else detached stays "" (no session).
 * @param {string} dir @param {string} branch
 */
export function sessionBranch(dir, branch) {
  if (branch) return branch;
  const name = basename(dir);
  const topic = basename(dirname(dir)) === ".loops" && name.startsWith("plan-") ? name.slice(5) : "";
  return topic ? branchKinds().branch("plan", topic) : "";
}

/** Reads the worktree's facts (branch, transcript, plan, session record) and chooses. */
export function chooseFor(
  /** @type {string} */ dir,
  projects = /** @type {string | undefined} */ (undefined),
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
  const choice = chooseCommand({
    dir,
    branch,
    conversation: hasConversation(dir, projects ?? claudeProjects(claudeEnvOf(kind, main))),
    runThrough: existsSync(plan) && runThrough(readFileSync(plan, "utf8")),
    record,
    plannerModel: kind === "plan" ? plannerModelFor(topic, main) : DEFAULT_MODEL,
    ...(kind === "prd" ? { orchestrator: orchestratorModelFor(topic, main, record) } : {}),
    carryOn,
    permissionMode: permissionModeOf(loadMachineConfig()),
    headless:
      kind !== "hotfix" && isHeadless(record)
        ? headlessFacts(`${kind}-${topic}`, /** @type {any} */ (record), dir, kind, main, sessions, projects)
        : undefined,
  });
  if (choice.mode !== "attach") trustWorktree(dir, { main, state: claudeState(claudeEnvOf(kind, main)) });
  return choice;
}

if (isMain(import.meta.url)) {
  const dir = process.argv[2];
  const onMain = dir === "--main";
  const carryOn = !onMain && process.argv[3] === "--carry-on";
  if (!dir || (onMain && !(process.argv[3] && process.argv[4])) || (!onMain && process.argv[3] && !carryOn)) {
    console.error("usage: open-session.mjs <worktree dir> [--carry-on] | --main <name> <main checkout>");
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
