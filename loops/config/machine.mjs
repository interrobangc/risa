// The machine config: one JSON file outside every repo, in the user's home beside
// Risa's releases (~/.risa/machine.json), listing the repos Risa works in on this
// machine. This module is its loader and the only code that knows its shape;
// lib.sh's find_repo and work_switch call it, and only when the file is there.
//
//   {
//     "flavor": "starfleet",
//     "repos": [
//       { "path": "/Users/me/git/app", "work": true },
//       { "path": "/Users/me/git/risa", "work": false,
//         "claudeConfigDir": { "orchestrator": "/Users/me/.claude-work" } }
//     ],
//     "accounts": [
//       { "name": "main", "dir": "~/.claude" },
//       { "name": "work", "dir": "/Users/me/.claude-work" }
//     ]
//   }
//
// Each repo: `path` (its main checkout, absolute), `work` (the work switch:
// whether the dispatcher and start, queue, plan and slice may start work there)
// and `claudeConfigDir` (the Claude Code config folder its sessions use: one
// absolute path, or one per role). Unknown keys are errors, so a typo can't hide.
// `flavor` (optional, top level): the flavor pack the machine's sessions wear,
// one of flavor.mjs's FLAVORS (`starfleet`, the default, or `none`).
// `accounts` (optional, top level): the Claude accounts sessions may open on, at least
// two `{ name, dir }` (names unique, `[A-Za-z0-9_-]+`; `dir` a Claude Code config folder,
// absolute or `~/…`); the first is the main one. account.mjs keeps which is current.
// `headless` (optional, top level; RISA-438): the session kinds the dispatcher starts as
// Claude Code background sessions instead of in a tab, a list of `plan`, `prd`,
// `slice` and `side` (`["plan"]` tries it on planners first; `slice`, RISA-912: `risa slice`
// starts the slice as its own headless session; `side` is accepted and ignored: `risa job
// agent` opens its side agent in a tab, RISA-1926); headlessKinds reads it, and with it
// absent every session opens in a tab (and every slice as a subagent) as before.
// `lanes` (optional, top level; fleet-placement): the machine-wide cap on running
// orchestrator lanes, a whole number from 1 to MAX_LANES, across every repo listed
// (laneCapOf; absent: no machine-wide cap). `tags` (optional, top level): what this
// machine offers placement, a list of `[a-z0-9-]+` with no repeats (tagsOf; absent: none).
// Both go into the machine's record in the inbox store (fleet-machine.mjs).
// `hub` (optional, top level; fleet-state): the fleet hub's database, `{ "url": "…" }`
// with one string field, a `postgres://…` URL (or `pglite:<folder>` in dev). hubUrlOf
// reads it: RISA_HUB_URL overrides it (set empty: no hub). Set it on a machine only once
// every project there pins a release that reads it; an older release rejects the key.
// `usage` (optional, top level; RISA-1402): the dispatcher's usage lines, in percent of each
// plan window, `{ "drain": { "fiveHour": 98, "weekly": 99 }, "stop": { "fiveHour": 99.5,
// "weekly": 99.5 } }`, any part left out taking USAGE_LINES' (those values): at a drain line
// nothing new starts, at a stop line the managed lanes end (dispatch/drain-core.mjs). Each a number over 0,
// up to 100, a drain line never above its window's stop line. The dispatcher reads them every
// tick (usageLinesOf), so an edit counts at the next one; RISA_USAGE_DRAIN and
// RISA_USAGE_STOP override them for both windows. `usage.notice` (RISA-1503), the same shape
// and checks but no default: the watchdog's usage notice, told once per account and window
// at or over its line (usage-notice.ts); a window left out, or no `notice`, is off
// (noticeLinesOf). The same caveat as hub's.
// `sessions` (optional, top level; RISA-1391): `{ "permissionMode": "<mode>" }`, the
// Claude Code permission mode every session Risa starts or reopens is given
// (`--permission-mode`, session.sh and open-session.mjs), one of PERMISSION_MODES;
// permissionModeOf reads it, `auto` without it. Explicit, so a session never takes
// whatever mode its tab or Claude Code's settings would give it. Its `inboxModel`
// (RISA-1823): the model the inbox session opens on (`prd.sh inbox`, a reopen and a
// rotation alike; a hand start's --model wins), an alias (`sonnet`, `opus`) or a full
// model id; inboxModelOf reads it, INBOX_MODEL (`sonnet`) without it. The same caveat as
// hub's. Its `landerModel` (RISA-1884): the machine-wide model of a lander topic's
// orchestrator (dispatch/lander-model.ts; a project's `lander.model` wins), checked as `inboxModel`;
// landerModelOf reads it, undefined without it. Set any of these keys only once every
// project on the machine pins a release that reads it, as an older one refuses the unknown key.
// `agents` (optional, top level): `{ "<role>": { "cli": "claude" | "codex", "model": "<name>" } }`,
// the CLI and model a one-shot role (AGENT_ROLES: skeptic, review, planner) runs on; a `codex`
// entry needs a model. sessions/agent-cli.ts's agentFor reads it; a role it doesn't name runs on
// Claude. The same caveat as hub's.
//
// The work switch. No machine config: on everywhere (today's behaviour). With one:
// the repo's `work`, else off for the tool's own repo (its risa.json says
// `tool.self`) and on for every other, so a machine that runs Risa from a release
// spends nothing on Risa's own backlog until it is turned on. RISA_WORK_SELF=1
// turns it on for the process that has it (and what it starts), whatever the file
// says. Reads (status, the backlog, asks, notices, doc) never ask the switch.
//
// Where it lives: RISA_MACHINE_CONFIG (a path; empty: no machine config, which the
// tests use), else ~/.risa/machine.json. lib.sh reads the same variable to see
// whether the file is there before it starts Node.
//
// The git floor: GIT_FLOOR, which `git init -b` needs. `machine.mjs check` (the
// install's last step) and the Vitest global setup (test-global-setup.mjs) refuse an
// older git with gitFloorLine's one line; risa's other commands don't check.
//
//   node machine.mjs check                  the git floor, then loads it, then each
//                                           backup account's links (account-links.mjs:
//                                           missing links and skips are problems, unknown
//                                           entries notes); prints each problem; exit 2 on
//                                           a git or config problem, 3 on link problems
//                                           only (ACCOUNT_LINKS_EXIT: the machine's account
//                                           folders, which a release's smoke only notes)
//   node machine.mjs repo --cwd <dir>       the main checkout of DIR's repo when the
//                                           file lists it, then its project config's
//                                           path (configFor: DIR's checkout's own
//                                           config in either form, else the main
//                                           checkout's); exit 1 when it doesn't; 2,
//                                           one line, when a checkout has both forms
//   node machine.mjs permission-mode       prints the sessions' permission mode
//                                           (permissionModeOf); exit 2 on a bad file
//   node machine.mjs inbox-model           prints the inbox session's model
//                                           (inboxModelOf); exit 2 on a bad file
//   node machine.mjs work --main <m> [--who <cmd>]   exit 0 when the switch is on;
//                                           off: one line naming the switch and the
//                                           variable on stderr, exit 3
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_NAME, ConfigError, configIn, loadConfig } from "./config.mjs";
import { FLAVORS } from "../prompts/flavor.mjs";

/** The file's name, and its folder under the home: here and in lib.sh's machine_file. */
export const MACHINE_NAME = "machine.json";
export const MACHINE_DIR = ".risa";
/** The variable that turns the switch on for one process. */
export const WORK_VAR = "RISA_WORK_SELF";

/** The oldest git Risa and its tests run on: `git init -b` needs it. */
export const GIT_FLOOR = "2.28";

/**
 * `machine.mjs check`'s exit when its only problems are a backup account's links (a
 * skip, a missing link, a missing folder): the machine's own folders, which landing/install.mjs
 * passes on and a release's smoke notes without failing (RISA-1521).
 */
export const ACCOUNT_LINKS_EXIT = 3;

/** The major.minor `git --version` printed, or null when it isn't one. @param {string} text */
const gitVersionOf = (text) => {
  const m = /^git version (\d+)\.(\d+)/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/**
 * Whether `git --version`'s output names a git under GIT_FLOOR; an unreadable one is.
 * @param {string} versionText
 */
export function gitTooOld(versionText) {
  const v = gitVersionOf(versionText);
  if (!v) return true;
  const [fMajor, fMinor] = GIT_FLOOR.split(".").map(Number);
  return v[0] < fMajor || (v[0] === fMajor && v[1] < fMinor);
}

/**
 * The one line refusing the git on ENV's PATH, or null when it meets the floor.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function gitFloorLine(env = process.env) {
  let text;
  try {
    text = execFileSync("git", ["--version"], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return `git: no git runs here; Risa needs git ${GIT_FLOOR} or newer`;
  }
  if (!gitTooOld(text)) return null;
  const v = text.trim().split("\n")[0];
  return gitVersionOf(text)
    ? `git: ${v.replace(/^git version /, "")} is older than ${GIT_FLOOR}; Risa needs git ${GIT_FLOOR} or newer (git init -b)`
    : `git: \`git --version\` printed "${v}", not a version; Risa needs git ${GIT_FLOOR} or newer`;
}

/** A problem with the machine config: `problems` has one line per field. */
export class MachineConfigError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(problems.join("\n"));
    this.name = "MachineConfigError";
    this.problems = problems;
  }
}

/** @param {unknown} v */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {unknown} v */
const absPath = (v) => typeof v === "string" && isAbsolute(v) && !/[\n\r\t]/.test(v);
const ROLE = /^[a-z][a-z0-9-]*$/;

/** The kinds `headless` may list: planners, orchestrators, slices and side agents (headless.mjs HEADLESS_KINDS). */
const HEADLESS_KINDS = /** @type {const} */ (["plan", "prd", "slice", "side"]);

/** The highest machine-wide lane cap `lanes` may set. */
export const MAX_LANES = 12;
const TAG = /^[a-z0-9-]+$/;

/** The problems with the `tags` value, one line each. @param {unknown} v */
function tagProblems(v) {
  if (!Array.isArray(v)) return ["tags: must be a list of tags (letters a-z, digits and -)"];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const seen = new Set();
  v.forEach((t, i) => {
    if (typeof t !== "string" || !TAG.test(t))
      problems.push(`tags.${i}: must be a tag of letters a-z, digits and -`);
    else if (seen.has(t)) problems.push(`tags.${i}: names ${t} twice`);
    else seen.add(t);
  });
  return problems;
}

/** The problems with the `hub` value, one line each. @param {unknown} v */
function hubProblems(v) {
  if (!isObject(v)) return ['hub: must be an object ({ "url": "postgres://…" })'];
  const h = /** @type {Record<string, unknown>} */ (v);
  /** @type {string[]} */
  const problems = [];
  for (const k of Object.keys(h)) if (k !== "url") problems.push(`hub.${k}: unknown key`);
  if (typeof h.url !== "string" || !h.url.trim())
    problems.push("hub.url: must be a string (the hub's database URL, postgres://…)");
  return problems;
}

/**
 * The usage lines with no `usage` key, in percent: the drain line (no start, plan or reopen)
 * and the stop line (managed lanes end) of the 5-hour and weekly windows (RISA-1402).
 */
export const USAGE_LINES = Object.freeze({
  drain: Object.freeze({ fiveHour: 98, weekly: 99 }),
  stop: Object.freeze({ fiveHour: 99.5, weekly: 99.5 }),
});
const USAGE_KINDS = /** @type {const} */ (["drain", "stop", "notice"]);
const USAGE_WINDOWS = /** @type {const} */ (["fiveHour", "weekly"]);
const USAGE_SHAPE =
  '{ "drain": { "fiveHour": 98, "weekly": 99 }, "stop": { "fiveHour": 99.5, "weekly": 99.5 } }';

/**
 * @typedef {{ fiveHour: number, weekly: number }} WindowLines
 * @typedef {{ drain?: Partial<WindowLines>, stop?: Partial<WindowLines>, notice?: Partial<WindowLines> }} MachineUsage
 */

/**
 * The usage lines MACHINE sets (`usage`), each part it leaves out USAGE_LINES'.
 * @param {{ usage?: MachineUsage } | null | undefined} machine
 * @returns {{ drain: WindowLines, stop: WindowLines }}
 */
export const usageLinesOf = (machine) => ({
  drain: { ...USAGE_LINES.drain, ...machine?.usage?.drain },
  stop: { ...USAGE_LINES.stop, ...machine?.usage?.stop },
});

/**
 * The usage notice's lines MACHINE sets (`usage.notice`, RISA-1503): only the windows it
 * names; null with none (off).
 * @param {{ usage?: MachineUsage } | null | undefined} machine
 * @returns {Partial<WindowLines> | null}
 */
export function noticeLinesOf(machine) {
  const n = machine?.usage?.notice;
  if (!n) return null;
  /** @type {Partial<WindowLines>} */
  const out = {};
  for (const w of USAGE_WINDOWS) if (typeof n[w] === "number") out[w] = n[w];
  return Object.keys(out).length ? out : null;
}

/** The problems with the `usage` value, one line per field. @param {unknown} v */
function usageProblems(v) {
  if (!isObject(v)) return [`usage: must be an object (${USAGE_SHAPE})`];
  const u = /** @type {Record<string, unknown>} */ (v);
  /** @type {string[]} */
  const problems = [];
  for (const [kind, lines] of Object.entries(u)) {
    if (!(/** @type {readonly string[]} */ (USAGE_KINDS).includes(kind))) {
      problems.push(`usage.${kind}: unknown key`);
      continue;
    }
    if (!isObject(lines)) {
      problems.push(`usage.${kind}: must be an object ({ "fiveHour": <percent>, "weekly": <percent> })`);
      continue;
    }
    for (const [w, n] of Object.entries(/** @type {Record<string, unknown>} */ (lines)))
      if (!(/** @type {readonly string[]} */ (USAGE_WINDOWS).includes(w)))
        problems.push(`usage.${kind}.${w}: unknown key`);
      else if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 100)
        problems.push(`usage.${kind}.${w}: must be a percent over 0, up to 100`);
  }
  if (problems.length) return problems;
  const lines = usageLinesOf({ usage: /** @type {MachineUsage} */ (u) });
  for (const w of USAGE_WINDOWS)
    if (lines.drain[w] > lines.stop[w])
      problems.push(`usage.drain.${w}: ${lines.drain[w]} is above its stop line ${lines.stop[w]}`);
  return problems;
}

/** The modes `claude --permission-mode` takes (Claude Code 2.1), and the one sessions get by default. */
export const PERMISSION_MODES = /** @type {const} */ ([
  "auto",
  "acceptEdits",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
]);
export const DEFAULT_PERMISSION_MODE = "auto";
/** The model the inbox session opens on without `sessions.inboxModel`. */
export const INBOX_MODEL = "sonnet";
/** A model name: an alias (`sonnet`) or a full model id (`claude-sonnet-5-5`). */
const MODEL_NAME = /^[A-Za-z0-9._:-]+$/;

/** The roles `agents` may name: here so this context imports nothing from sessions. */
export const AGENT_ROLES = /** @type {const} */ (["skeptic", "review", "planner"]);
const AGENT_CLIS = /** @type {const} */ (["claude", "codex"]);

/**
 * @typedef {(typeof AGENT_ROLES)[number]} AgentRole
 * @typedef {(typeof AGENT_CLIS)[number]} AgentCli
 */

/** The problems with the `agents` value, one line per field. @param {unknown} v */
function agentsProblems(v) {
  if (!isObject(v))
    return ['agents: must be an object ({ "<role>": { "cli": "codex", "model": "<model>" } })'];
  /** @type {string[]} */
  const problems = [];
  for (const [role, entry] of Object.entries(/** @type {Record<string, unknown>} */ (v))) {
    const at = `agents.${role}`;
    if (!(/** @type {readonly string[]} */ (AGENT_ROLES).includes(role))) {
      problems.push(`${at}: unknown role (one of ${AGENT_ROLES.join(", ")})`);
      continue;
    }
    if (!isObject(entry)) {
      problems.push(`${at}: must be an object ({ cli, model })`);
      continue;
    }
    const a = /** @type {Record<string, unknown>} */ (entry);
    for (const k of Object.keys(a))
      if (k !== "cli" && k !== "model") problems.push(`${at}.${k}: unknown key`);
    if (!(/** @type {readonly unknown[]} */ (AGENT_CLIS).includes(a.cli)))
      problems.push(`${at}.cli: must be one of ${AGENT_CLIS.join(", ")}`);
    if ("model" in a && !(typeof a.model === "string" && MODEL_NAME.test(a.model)))
      problems.push(`${at}.model: must be a model name (letters, digits, . _ : -)`);
    else if (a.cli === "codex" && !("model" in a)) problems.push(`${at}.model: a codex role needs a model`);
  }
  return problems;
}

/** The problems with the `sessions` value, one line per field. @param {unknown} v */
function sessionsProblems(v) {
  if (!isObject(v)) return ['sessions: must be an object ({ "permissionMode": "auto" })'];
  const o = /** @type {Record<string, unknown>} */ (v);
  /** @type {string[]} */
  const problems = [];
  for (const k of Object.keys(o))
    if (k !== "permissionMode" && k !== "inboxModel" && k !== "landerModel")
      problems.push(`sessions.${k}: unknown key`);
  if (
    "permissionMode" in o &&
    !(/** @type {readonly unknown[]} */ (PERMISSION_MODES).includes(o.permissionMode))
  )
    problems.push(`sessions.permissionMode: must be one of ${PERMISSION_MODES.join(", ")}`);
  if ("inboxModel" in o && !(typeof o.inboxModel === "string" && MODEL_NAME.test(o.inboxModel)))
    problems.push("sessions.inboxModel: must be a model name (letters, digits, . _ : -)");
  if ("landerModel" in o && !(typeof o.landerModel === "string" && MODEL_NAME.test(o.landerModel)))
    problems.push("sessions.landerModel: must be a model name (letters, digits, . _ : -)");
  return problems;
}

const ACCOUNT_NAME = /^[A-Za-z0-9_-]+$/;
const ACCOUNT_SHAPE = "{ name, dir }";

/** The problems with the `accounts` value, one line per field. @param {unknown} v */
function accountProblems(v) {
  if (!Array.isArray(v) || v.length < 2)
    return [`accounts: must be a list of at least two accounts (${ACCOUNT_SHAPE})`];
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const seen = new Set();
  v.forEach((acct, i) => {
    const at = `accounts.${i}`;
    if (!isObject(acct)) return void problems.push(`${at}: must be an object (${ACCOUNT_SHAPE})`);
    const a = /** @type {Record<string, unknown>} */ (acct);
    for (const k of Object.keys(a))
      if (!["name", "dir"].includes(k)) problems.push(`${at}.${k}: unknown key`);
    if (typeof a.name !== "string" || !ACCOUNT_NAME.test(a.name))
      problems.push(`${at}.name: must be a name of letters, digits, _ and -`);
    else if (seen.has(a.name)) problems.push(`${at}.name: names ${a.name} twice`);
    else seen.add(a.name);
    const home = typeof a.dir === "string" && a.dir.startsWith("~/") && !/[\n\r\t]/.test(a.dir);
    if (!home && !absPath(a.dir))
      problems.push(`${at}.dir: must be an absolute path or ~/… (a Claude config folder)`);
  });
  return problems;
}

/**
 * The problems with a parsed machine config, one line per field; none when valid.
 * @param {unknown} raw what JSON.parse gave
 * @returns {string[]}
 */
export function machineProblems(raw) {
  if (!isObject(raw)) return ["the file must hold one JSON object"];
  const top = /** @type {Record<string, unknown>} */ (raw);
  /** @type {string[]} */
  const problems = [];
  for (const k of Object.keys(top))
    if (
      ![
        "repos",
        "flavor",
        "accounts",
        "headless",
        "lanes",
        "tags",
        "hub",
        "usage",
        "sessions",
        "agents",
        "followReleases",
        "accountMode",
        "install",
      ].includes(k)
    )
      problems.push(`${k}: unknown key`);
  if ("flavor" in top && !FLAVORS.includes(/** @type {string} */ (top.flavor)))
    problems.push(`flavor: must be one of ${FLAVORS.join(", ")}`);
  if ("accounts" in top) problems.push(...accountProblems(top.accounts));
  if (
    "lanes" in top &&
    !(Number.isInteger(top.lanes) && Number(top.lanes) >= 1 && Number(top.lanes) <= MAX_LANES)
  )
    problems.push(`lanes: must be a whole number from 1 to ${MAX_LANES} (the machine's lane cap)`);
  if ("followReleases" in top && typeof top.followReleases !== "boolean")
    problems.push("followReleases: must be true or false");
  if ("accountMode" in top && !ACCOUNT_MODES.includes(/** @type {string} */ (top.accountMode)))
    problems.push(`accountMode: must be one of ${ACCOUNT_MODES.join(", ")}`);
  if (
    "install" in top &&
    !(Array.isArray(top.install) && top.install.every((c) => typeof c === "string" && c.trim() !== ""))
  )
    problems.push("install: must be a list of non-empty command strings");
  if ("tags" in top) problems.push(...tagProblems(top.tags));
  if ("hub" in top) problems.push(...hubProblems(top.hub));
  if ("usage" in top) problems.push(...usageProblems(top.usage));
  if ("sessions" in top) problems.push(...sessionsProblems(top.sessions));
  if ("agents" in top) problems.push(...agentsProblems(top.agents));
  if (
    "headless" in top &&
    !(
      Array.isArray(top.headless) &&
      top.headless.every((k) => /** @type {readonly unknown[]} */ (HEADLESS_KINDS).includes(k))
    )
  )
    problems.push(
      `headless: must be a list of ${HEADLESS_KINDS.slice(0, -1).join(", ")} and ${HEADLESS_KINDS.at(-1)} (the kinds started headless)`,
    );
  if (!Array.isArray(top.repos)) {
    problems.push("repos: must be a list of repos ({ path, work?, claudeConfigDir? })");
    return problems;
  }
  /** @type {Set<string>} */
  const seen = new Set();
  top.repos.forEach((repo, i) => {
    const at = `repos.${i}`;
    if (!isObject(repo))
      return void problems.push(`${at}: must be an object ({ path, work?, claudeConfigDir? })`);
    const r = /** @type {Record<string, unknown>} */ (repo);
    for (const k of Object.keys(r))
      if (!["path", "work", "claudeConfigDir"].includes(k)) problems.push(`${at}.${k}: unknown key`);
    if (!absPath(r.path)) problems.push(`${at}.path: must be an absolute path (the repo's main checkout)`);
    else if (seen.has(resolve(String(r.path)))) problems.push(`${at}.path: lists ${r.path} twice`);
    else seen.add(resolve(String(r.path)));
    if ("work" in r && typeof r.work !== "boolean") problems.push(`${at}.work: must be true or false`);
    if ("claudeConfigDir" in r) {
      const c = r.claudeConfigDir;
      if (isObject(c)) {
        const roles = Object.entries(/** @type {Record<string, unknown>} */ (c));
        if (!roles.length) problems.push(`${at}.claudeConfigDir: names no role`);
        for (const [role, dir] of roles)
          if (!ROLE.test(role)) problems.push(`${at}.claudeConfigDir.${role}: must be a role's name`);
          else if (!absPath(dir)) problems.push(`${at}.claudeConfigDir.${role}: must be an absolute path`);
      } else if (!absPath(c))
        problems.push(
          `${at}.claudeConfigDir: must be an absolute path, or one per role ({ "orchestrator": … })`,
        );
    }
  });
  return problems;
}

/**
 * Where the machine config is, or null when RISA_MACHINE_CONFIG is set empty (none).
 * @param {Record<string, string | undefined>} [env]
 */
export function machineConfigPath(env = process.env) {
  if (env.RISA_MACHINE_CONFIG !== undefined)
    return env.RISA_MACHINE_CONFIG ? resolve(env.RISA_MACHINE_CONFIG) : null;
  return join(env.HOME || homedir(), MACHINE_DIR, MACHINE_NAME);
}

const ACCOUNT_MODES = ["balanced", "machine-locked"];

/**
 * @typedef {{ path: string, work?: boolean, claudeConfigDir?: string | Record<string, string> }} MachineRepo
 * @typedef {{ name: string, dir: string }} MachineAccount
 * @typedef {{ repos: MachineRepo[], path: string, flavor?: string, accounts?: MachineAccount[],
 *   headless?: ("plan" | "prd" | "slice" | "side")[], lanes?: number, tags?: string[],
 *   hub?: { url: string }, usage?: MachineUsage, followReleases?: boolean,
 *   accountMode?: "balanced" | "machine-locked", install?: string[],
 *   sessions?: { permissionMode?: string, inboxModel?: string, landerModel?: string },
 *   agents?: Partial<Record<AgentRole, { cli: AgentCli, model?: string }>> }} Machine
 */

/**
 * The machine config, checked; null when there is none (no file, or
 * RISA_MACHINE_CONFIG empty). Throws a MachineConfigError naming every problem.
 * @param {{ path?: string | null, env?: Record<string, string | undefined> }} [opts]
 * @returns {Machine | null}
 */
export function loadMachineConfig({ path, env = process.env } = {}) {
  const file = path === undefined ? machineConfigPath(env) : path;
  if (!file) return null;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw new MachineConfigError([
      `${file}: can't read the machine config (${e instanceof Error ? e.message : e})`,
    ]);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new MachineConfigError([`${file}: not JSON (${e instanceof Error ? e.message : e})`]);
  }
  const problems = machineProblems(raw);
  if (problems.length) throw new MachineConfigError(problems.map((p) => `${file}: ${p}`));
  return {
    repos: raw.repos,
    path: file,
    ...(raw.flavor ? { flavor: raw.flavor } : {}),
    ...(raw.accounts ? { accounts: raw.accounts } : {}),
    ...(raw.headless ? { headless: raw.headless } : {}),
    ...("lanes" in raw ? { lanes: raw.lanes } : {}),
    ...("tags" in raw ? { tags: raw.tags } : {}),
    ...("hub" in raw ? { hub: raw.hub } : {}),
    ...("usage" in raw ? { usage: raw.usage } : {}),
    ...("sessions" in raw ? { sessions: raw.sessions } : {}),
    ...("agents" in raw ? { agents: raw.agents } : {}),
    ...("followReleases" in raw ? { followReleases: raw.followReleases } : {}),
    ...("accountMode" in raw ? { accountMode: raw.accountMode } : {}),
    ...("install" in raw ? { install: raw.install } : {}),
  };
}

/**
 * The machine's account mode: `balanced` when unset or with no config.
 * @param {Machine | null} machine
 * @returns {"balanced" | "machine-locked"}
 */
export function accountModeOf(machine) {
  return machine?.accountMode ?? "balanced";
}

/**
 * The machine config's Claude accounts, the main one first; none without `accounts`.
 * @param {Machine | null} machine
 * @returns {MachineAccount[]}
 */
export const accountsOf = (machine) => machine?.accounts ?? [];

/**
 * The kinds the dispatcher starts headless on this machine (`headless`); none without it.
 * @param {Machine | null | undefined} machine
 * @returns {("plan" | "prd" | "slice" | "side")[]}
 */
export const headlessKinds = (machine) => machine?.headless ?? [];

/**
 * The machine-wide cap on running orchestrator lanes (`lanes`); null without one: no cap.
 * @param {Machine | null | undefined} machine
 * @returns {number | null}
 */
export const laneCapOf = (machine) => machine?.lanes ?? null;

/**
 * The tags this machine offers placement (`tags`); none without them.
 * @param {Machine | null | undefined} machine
 * @returns {string[]}
 */
export const tagsOf = (machine) => machine?.tags ?? [];

/**
 * The permission mode Risa's sessions are given (`sessions.permissionMode`), `auto` without one.
 * @param {Machine | null | undefined} machine
 * @returns {string}
 */
export const permissionModeOf = (machine) => machine?.sessions?.permissionMode ?? DEFAULT_PERMISSION_MODE;

/**
 * The model the inbox session opens on (`sessions.inboxModel`), INBOX_MODEL without one.
 * @param {Machine | null | undefined} machine
 * @returns {string}
 */
export const inboxModelOf = (machine) => machine?.sessions?.inboxModel ?? INBOX_MODEL;

/**
 * The machine-wide model of a lander topic's orchestrator (`sessions.landerModel`), undefined
 * without one (dispatch/lander-model.ts gives the default).
 * @param {Machine | null | undefined} machine
 * @returns {string | undefined}
 */
export const landerModelOf = (machine) => machine?.sessions?.landerModel;

/**
 * The machine's install steps (RISA-1801): `install`, a list of commands run from the home
 * folder at the end of every `risa install`, after the projects' steps; `[]` without it.
 * @param {Machine | null | undefined} machine
 * @returns {string[]}
 */
export const installStepsOf = (machine) => machine?.install ?? [];

/** The variable that names the hub's URL over the machine config's `hub.url`. */
export const HUB_VAR = "RISA_HUB_URL";

/**
 * The hub's database URL: RISA_HUB_URL when set (empty: none), else `hub.url`, else null.
 * @param {Machine | null | undefined} machine
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function hubUrlOf(machine, env = process.env) {
  if (env[HUB_VAR] !== undefined) return env[HUB_VAR] || null;
  return machine?.hub?.url ?? null;
}

/** A path with its symlinks resolved, when it exists. @param {string} p */
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * The machine config's entry for the repo whose main checkout is MAIN, or null.
 * @param {Machine | null} machine @param {string} main
 * @returns {MachineRepo | null}
 */
export function repoEntry(machine, main) {
  if (!machine) return null;
  const want = real(main);
  return machine.repos.find((r) => real(r.path) === want) ?? null;
}

/**
 * The Claude Code config folder the entry names for ROLE (its own, else `default`),
 * or for every role; null when it names none. For the host module (slice 7).
 * @param {MachineRepo | null} entry @param {string} [role]
 */
export function claudeConfigDirOf(entry, role) {
  const c = entry?.claudeConfigDir;
  if (!c) return null;
  if (typeof c === "string") return c;
  return (role && c[role]) || c.default || null;
}

/**
 * The work switch for the repo whose main checkout is MAIN.
 * @param {{ main: string, config?: Record<string, any>, machine?: Machine | null,
 *   env?: Record<string, string | undefined> }} facts the repo's risa.json values
 *   (default: loadConfig's) and the machine config (default: loadMachineConfig's)
 * @returns {{ on: boolean, why: string }} why: what decided it, in words
 */
export function workSwitch({ main, config, machine, env = process.env }) {
  if (env[WORK_VAR] === "1") return { on: true, why: `${WORK_VAR}=1 turns it on for this process` };
  const m = machine === undefined ? loadMachineConfig({ env }) : machine;
  if (!m) return { on: true, why: "no machine config: on" };
  const entry = repoEntry(m, main);
  if (typeof entry?.work === "boolean")
    return { on: entry.work, why: `"work": ${entry.work} for ${main} in ${m.path}` };
  const self = (config ?? loadConfig({ env }).config).tool?.self === true;
  return self
    ? {
        on: false,
        why: `off by default for the tool's own repo (${main}): set "work": true for it in ${m.path}`,
      }
    : { on: true, why: `on by default (${m.path} sets no "work" for ${main})` };
}

/**
 * The one line a command that would start work prints when the switch is off.
 * @param {string} who the command (start, queue, plan, slice, dispatch)
 * @param {{ why: string }} sw
 */
export const workOffLine = (who, sw) =>
  `${who}: the work switch is off (${sw.why}); ${WORK_VAR}=1 turns it on for one shell or session`;

/** The main checkout of the repo DIR is in, or null outside one. @param {string} dir */
export function mainOf(dir) {
  try {
    const out = execFileSync("git", ["-C", dir, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split("\n")[0]?.replace(/^worktree /, "") || null;
  } catch {
    return null;
  }
}

/**
 * The project config a checkout reads: its own when it has one, in either form (a
 * worktree's, so a branch's config change shows there), else the main checkout's;
 * with neither, the main checkout's risa.json (the path the loader then names).
 * @param {{ top: string, main: string, exists?: (path: string) => boolean,
 *   find?: (dir: string) => string | null }} facts TOP, the checkout's root; MAIN, the
 *   repo's main checkout; FIND, a checkout's config (config.mjs configIn, which throws
 *   a ConfigError on both forms); EXISTS, a test's stand-in for the disk, which sees
 *   the risa.json form only
 */
export function configFor({ top, main, exists, find }) {
  const own = (/** @type {string} */ dir) =>
    exists?.(join(dir, CONFIG_NAME)) ? join(dir, CONFIG_NAME) : null;
  const look = find ?? (exists ? own : configIn);
  return look(top) ?? look(main) ?? join(main, CONFIG_NAME);
}

/** The root of the checkout DIR is in, or null outside one. @param {string} dir */
function topOf(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/** Exits 2 with one `machine.mjs: …` line on a machine config that doesn't load. */
function loadOrExit() {
  try {
    return loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    process.stderr.write(`machine config: ${e.problems.join("; ")}\n`);
    process.exit(2);
  }
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/** The command line, ARGV after the script's path. @param {string[]} argv */
export function main(argv) {
  const [verb, ...args] = argv;
  /** @param {string} name */
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const usage = () => {
    console.error(
      "usage: machine.mjs check | repo --cwd <dir> | permission-mode | inbox-model | work --main <main> [--who <cmd>]",
    );
    return process.exit(2);
  };
  if (verb === "check") {
    const git = gitFloorLine();
    if (git) {
      console.error(git);
      process.exit(2);
    }
    const m = loadOrExit();
    // A backup account's links (account-links.mjs, loaded here: it imports this module).
    if (accountsOf(m).length)
      void import("./account-links.mjs").then(({ linkProblems }) => {
        const { problems, notes } = linkProblems(m);
        for (const n of notes) console.log(`note: ${n}`);
        for (const p of problems) console.error(p);
        if (problems.length) process.exit(ACCOUNT_LINKS_EXIT);
      });
  } else if (verb === "repo") {
    const cwd = opt("--cwd") ?? usage();
    const m = loadOrExit();
    const main = mainOf(cwd);
    const entry = main ? repoEntry(m, main) : null;
    if (!entry || !main) process.exit(1);
    try {
      console.log(`${main}\n${configFor({ top: topOf(cwd) ?? main, main })}`);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      process.stderr.write(`machine.mjs: ${e.problems.join("; ")}\n`);
      process.exit(2);
    }
  } else if (verb === "permission-mode") {
    console.log(permissionModeOf(loadOrExit()));
  } else if (verb === "inbox-model") {
    console.log(inboxModelOf(loadOrExit()));
  } else if (verb === "work") {
    const main = opt("--main") ?? usage();
    const m = loadOrExit();
    const sw = workSwitch({ main, machine: m });
    if (!sw.on) {
      console.error(workOffLine(opt("--who") ?? "work", sw));
      process.exit(3);
    }
  } else usage();
}

if (isMain()) main(process.argv.slice(2));
