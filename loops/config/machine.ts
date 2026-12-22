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
// one of flavor.ts's FLAVORS (`starfleet`, the default, or `none`).
// `accounts` (optional, top level): the Claude accounts sessions may open on, at least
// two `{ name, dir }` (names unique, `[A-Za-z0-9_-]+`; `dir` a Claude Code config folder,
// absolute or `~/…`); the first is the main one. account.ts keeps which is current.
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
// Both go into the machine's record in the inbox store (fleet-machine.ts).
// `hub` (optional, top level; fleet-state): the fleet hub's database, `{ "url": "…" }`
// with one string field, a `postgres://…` URL (or `pglite:<folder>` in dev). hubUrlOf
// reads it: RISA_HUB_URL overrides it (set empty: no hub). Set it on a machine only once
// every project there pins a release that reads it; an older release rejects the key.
// `usage` (optional, top level; RISA-1402): the dispatcher's usage lines, in percent of each
// plan window, `{ "drain": { "fiveHour": 98, "weekly": 99 }, "stop": { "fiveHour": 99.5,
// "weekly": 99.5 } }`, any part left out taking USAGE_LINES' (those values): at a drain line
// nothing new starts, at a stop line the managed lanes end (dispatch/drain-core.ts). Each a number over 0,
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
// landerModelOf reads it, undefined without it. Its `tenderTools` (lean-start, RISA-2215): the
// tender's built-in Claude Code tool list, comma-separated names (letters, digits, `_`), passed
// as `--tools` (open-session.ts's chooseMainCommand); tenderToolsOf reads it, null (off, every
// tool) without it. No other session reads it. Set any of these keys only once every
// project on the machine pins a release that reads it, as an older one refuses the unknown key.
// `agents` (optional, top level): `{ "<role>": { "cli": "claude" | "codex", "model": "<name>", "effort": "<effort>" } }`,
// the CLI and model a role (AGENT_ROLES: the one-shots skeptic, review, planner, the slice builder, and the
// orchestrator and topic planner sessions, which then run headless) runs on; a `codex`
// entry needs a model, and may name its reasoning effort (CODEX_EFFORTS; medium without it: agent-cli.ts
// effortArgs; RISA-4428). sessions/agent-cli.ts's agentFor reads it; a role it doesn't name runs on
// Claude. The same caveat as hub's.
// `codexReview` (optional, top level; RISA-4567): `{ "topic": false, "fixTopic": true, "hotfix": true }`,
// which PR types ask for a Codex review, each on when left out; a project's own `codexReview`
// wins, type by type (landing/codex-types.ts). The same caveat as hub's.
// `builder` (optional, top level; RISA-4691): `{ "default": false }`, whether new topics and fix
// topics get a builder, on when left out; a project's own `builder.default` wins
// (sessions/builder-default.ts). The same caveat as hub's.
// An area's own group (`jobs`; RISA-4773): the settings its settings.json marks for a machine
// (settings.ts, setting.ts); a project's own value wins. The same caveat as hub's.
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
// The git floor: GIT_FLOOR, which `git init -b` needs. `machine.ts check` (the
// install's last step) and the Vitest global setup (test-global-setup.mjs) refuse an
// older git with gitFloorLine's one line; risa's other commands don't check.
//
//   node machine.ts check                   the git floor, then loads it, then each
//                                           backup account's links (account-links.ts:
//                                           missing links and skips are problems, unknown
//                                           entries notes); prints each problem; exit 2 on
//                                           a git or config problem, 3 on link problems
//                                           only (ACCOUNT_LINKS_EXIT: the machine's account
//                                           folders, which a release's smoke only notes)
//   node machine.ts repo --cwd <dir>        the main checkout of DIR's repo when the
//                                           file lists it, then its project config's
//                                           path (configFor: DIR's checkout's own
//                                           config in either form, else the main
//                                           checkout's); exit 1 when it doesn't; 2,
//                                           one line, when a checkout has both forms
//   node machine.ts permission-mode        prints the sessions' permission mode
//                                           (permissionModeOf); exit 2 on a bad file
//   node machine.ts inbox-model            prints the inbox session's model
//                                           (inboxModelOf); exit 2 on a bad file
//   node machine.ts work --main <m> [--who <cmd>]   exit 0 when the switch is on;
//                                           off: one line naming the switch and the
//                                           variable on stderr, exit 3
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CODEX_REVIEW_TYPES,
  CONFIG_NAME,
  ConfigError,
  configIn,
  loadConfig,
  machineSettingProblems,
  type CodexReviewType,
} from "./config.ts";
import { SETTING_GROUPS } from "./settings.ts";
import { FLAVORS } from "../prompts/flavor.ts";

type Env = Record<string, string | undefined>;

/** The file's name, and its folder under the home: here and in lib.sh's machine_file. */
export const MACHINE_NAME = "machine.json";
export const MACHINE_DIR = ".risa";
/** The variable that turns the switch on for one process. */
export const WORK_VAR = "RISA_WORK_SELF";

/** The oldest git Risa and its tests run on: `git init -b` needs it. */
export const GIT_FLOOR = "2.28";

/**
 * `machine.ts check`'s exit when its only problems are a backup account's links (a
 * skip, a missing link, a missing folder): the machine's own folders, which landing/install.ts
 * passes on and a release's smoke notes without failing (RISA-1521).
 */
export const ACCOUNT_LINKS_EXIT = 3;

/** The major.minor `git --version` printed, or null when it isn't one. */
const gitVersionOf = (text: string): [number, number] | null => {
  const m = /^git version (\d+)\.(\d+)/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/** Whether `git --version`'s output names a git under GIT_FLOOR; an unreadable one is. */
export function gitTooOld(versionText: string): boolean {
  const v = gitVersionOf(versionText);
  if (!v) return true;
  const [fMajor, fMinor] = GIT_FLOOR.split(".").map(Number);
  return v[0] < fMajor || (v[0] === fMajor && v[1] < fMinor);
}

/** The one line refusing the git on ENV's PATH, or null when it meets the floor. */
export function gitFloorLine(env: Env = process.env): string | null {
  let text: string;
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
  problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.name = "MachineConfigError";
    this.problems = problems;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const absPath = (v: unknown): boolean => typeof v === "string" && isAbsolute(v) && !/[\n\r\t]/.test(v);
const ROLE = /^[a-z][a-z0-9-]*$/;

/** The kinds `headless` may list: planners, orchestrators, slices and side agents (headless.ts HEADLESS_KINDS). */
const HEADLESS_KINDS = ["plan", "prd", "slice", "side"] as const;

/** The highest machine-wide lane cap `lanes` may set. */
export const MAX_LANES = 12;
const TAG = /^[a-z0-9-]+$/;

/** The problems with the `tags` value, one line each. */
function tagProblems(v: unknown): string[] {
  if (!Array.isArray(v)) return ["tags: must be a list of tags (letters a-z, digits and -)"];
  const problems: string[] = [];
  const seen = new Set<string>();
  v.forEach((t, i) => {
    if (typeof t !== "string" || !TAG.test(t))
      problems.push(`tags.${i}: must be a tag of letters a-z, digits and -`);
    else if (seen.has(t)) problems.push(`tags.${i}: names ${t} twice`);
    else seen.add(t);
  });
  return problems;
}

/** The problems with the `hub` value, one line each. */
function hubProblems(h: unknown): string[] {
  if (!isObject(h)) return ['hub: must be an object ({ "url": "postgres://…" })'];
  const problems: string[] = [];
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
const USAGE_KINDS = ["drain", "stop", "notice"] as const;
const USAGE_WINDOWS = ["fiveHour", "weekly"] as const;
const USAGE_SHAPE =
  '{ "drain": { "fiveHour": 98, "weekly": 99 }, "stop": { "fiveHour": 99.5, "weekly": 99.5 } }';

export type WindowLines = { fiveHour: number; weekly: number };
export type MachineUsage = {
  drain?: Partial<WindowLines>;
  stop?: Partial<WindowLines>;
  notice?: Partial<WindowLines>;
};

/** The usage lines MACHINE sets (`usage`), each part it leaves out USAGE_LINES'. */
export const usageLinesOf = (
  machine: { usage?: MachineUsage } | null | undefined,
): { drain: WindowLines; stop: WindowLines } => ({
  drain: { ...USAGE_LINES.drain, ...machine?.usage?.drain },
  stop: { ...USAGE_LINES.stop, ...machine?.usage?.stop },
});

/**
 * The usage notice's lines MACHINE sets (`usage.notice`, RISA-1503): only the windows it
 * names; null with none (off).
 */
export function noticeLinesOf(
  machine: { usage?: MachineUsage } | null | undefined,
): Partial<WindowLines> | null {
  const n = machine?.usage?.notice;
  if (!n) return null;
  const out: Partial<WindowLines> = {};
  for (const w of USAGE_WINDOWS) if (typeof n[w] === "number") out[w] = n[w];
  return Object.keys(out).length ? out : null;
}

/** The problems with the `usage` value, one line per field. */
function usageProblems(u: unknown): string[] {
  if (!isObject(u)) return [`usage: must be an object (${USAGE_SHAPE})`];
  const problems: string[] = [];
  for (const [kind, lines] of Object.entries(u)) {
    if (!(USAGE_KINDS as readonly string[]).includes(kind)) {
      problems.push(`usage.${kind}: unknown key`);
      continue;
    }
    if (!isObject(lines)) {
      problems.push(`usage.${kind}: must be an object ({ "fiveHour": <percent>, "weekly": <percent> })`);
      continue;
    }
    for (const [w, n] of Object.entries(lines))
      if (!(USAGE_WINDOWS as readonly string[]).includes(w)) problems.push(`usage.${kind}.${w}: unknown key`);
      else if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 100)
        problems.push(`usage.${kind}.${w}: must be a percent over 0, up to 100`);
  }
  if (problems.length) return problems;
  const lines = usageLinesOf({ usage: u as MachineUsage });
  for (const w of USAGE_WINDOWS)
    if (lines.drain[w] > lines.stop[w])
      problems.push(`usage.drain.${w}: ${lines.drain[w]} is above its stop line ${lines.stop[w]}`);
  return problems;
}

/** The modes `claude --permission-mode` takes (Claude Code 2.1), and the one sessions get by default. */
export const PERMISSION_MODES = [
  "auto",
  "acceptEdits",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
] as const;
export const DEFAULT_PERMISSION_MODE = "auto";
/** The model the inbox session opens on without `sessions.inboxModel`. */
export const INBOX_MODEL = "sonnet";
/** A model name: an alias (`sonnet`) or a full model id (`claude-sonnet-5-5`). */
const MODEL_NAME = /^[A-Za-z0-9._:-]+$/;
/** A tool list: comma-separated Claude Code tool names (`Bash,Read,Grep`). */
const TOOL_LIST = /^[A-Za-z0-9_]+(,[A-Za-z0-9_]+)*$/;

/** The roles `agents` may name: here so this context imports nothing from sessions. */
/** `planner` is the one-shot planner job; `topic-planner` the topic planner session (kind `plan`). */
export const AGENT_ROLES = [
  "skeptic",
  "review",
  "planner",
  "slice",
  "orchestrator",
  "topic-planner",
] as const;
const AGENT_CLIS = ["claude", "codex"] as const;
/** The reasoning efforts a Codex role may name: those its models take. */
export const CODEX_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;

export type AgentRole = (typeof AGENT_ROLES)[number];
export type AgentCli = (typeof AGENT_CLIS)[number];
export type CodexEffort = (typeof CODEX_EFFORTS)[number];

/** The problems with the `agents` value, one line per field. */
function agentsProblems(v: unknown): string[] {
  if (!isObject(v))
    return ['agents: must be an object ({ "<role>": { "cli": "codex", "model": "<model>" } })'];
  const problems: string[] = [];
  for (const [role, a] of Object.entries(v)) {
    const at = `agents.${role}`;
    if (!(AGENT_ROLES as readonly string[]).includes(role)) {
      problems.push(`${at}: unknown role (one of ${AGENT_ROLES.join(", ")})`);
      continue;
    }
    if (!isObject(a)) {
      problems.push(`${at}: must be an object ({ cli, model, effort })`);
      continue;
    }
    for (const k of Object.keys(a))
      if (k !== "cli" && k !== "model" && k !== "effort") problems.push(`${at}.${k}: unknown key`);
    if (!(AGENT_CLIS as readonly unknown[]).includes(a.cli))
      problems.push(`${at}.cli: must be one of ${AGENT_CLIS.join(", ")}`);
    if ("model" in a && !(typeof a.model === "string" && MODEL_NAME.test(a.model)))
      problems.push(`${at}.model: must be a model name (letters, digits, . _ : -)`);
    else if (a.cli === "codex" && !("model" in a)) problems.push(`${at}.model: a codex role needs a model`);
    if ("effort" in a && !(CODEX_EFFORTS as readonly unknown[]).includes(a.effort))
      problems.push(`${at}.effort: must be one of ${CODEX_EFFORTS.join(", ")}`);
    else if ("effort" in a && a.cli === "claude") problems.push(`${at}.effort: only a codex role takes one`);
  }
  return problems;
}

/** The problems with the `sessions` value, one line per field. */
function sessionsProblems(o: unknown): string[] {
  if (!isObject(o)) return ['sessions: must be an object ({ "permissionMode": "auto" })'];
  const problems: string[] = [];
  for (const k of Object.keys(o))
    if (k !== "permissionMode" && k !== "inboxModel" && k !== "landerModel" && k !== "tenderTools")
      problems.push(`sessions.${k}: unknown key`);
  if ("permissionMode" in o && !(PERMISSION_MODES as readonly unknown[]).includes(o.permissionMode))
    problems.push(`sessions.permissionMode: must be one of ${PERMISSION_MODES.join(", ")}`);
  if ("inboxModel" in o && !(typeof o.inboxModel === "string" && MODEL_NAME.test(o.inboxModel)))
    problems.push("sessions.inboxModel: must be a model name (letters, digits, . _ : -)");
  if ("landerModel" in o && !(typeof o.landerModel === "string" && MODEL_NAME.test(o.landerModel)))
    problems.push("sessions.landerModel: must be a model name (letters, digits, . _ : -)");
  if ("tenderTools" in o && !(typeof o.tenderTools === "string" && TOOL_LIST.test(o.tenderTools)))
    problems.push("sessions.tenderTools: must be comma-separated tool names (letters, digits, _)");
  return problems;
}

/** The problems with the `codexReview` value, one line per field. */
function codexReviewProblems(v: unknown): string[] {
  if (!isObject(v)) return ['codexReview: must be an object ({ "topic": false })'];
  return Object.entries(v).flatMap(([type, on]) =>
    !(CODEX_REVIEW_TYPES as readonly string[]).includes(type)
      ? [`codexReview.${type}: unknown key (one of ${CODEX_REVIEW_TYPES.join(", ")})`]
      : typeof on !== "boolean"
        ? [`codexReview.${type}: must be true or false`]
        : [],
  );
}

/** The problems with the `builder` value, one line per field. */
function builderProblems(v: unknown): string[] {
  if (!isObject(v)) return ['builder: must be an object ({ "default": false })'];
  return Object.entries(v).flatMap(([key, on]) =>
    key !== "default"
      ? [`builder.${key}: unknown key (only default)`]
      : typeof on !== "boolean"
        ? ["builder.default: must be true or false"]
        : [],
  );
}

const ACCOUNT_NAME = /^[A-Za-z0-9_-]+$/;
const ACCOUNT_SHAPE = "{ name, dir }";

/** The problems with the `accounts` value, one line per field. */
function accountProblems(v: unknown): string[] {
  if (!Array.isArray(v) || v.length < 2)
    return [`accounts: must be a list of at least two accounts (${ACCOUNT_SHAPE})`];
  const problems: string[] = [];
  const seen = new Set<string>();
  v.forEach((a, i) => {
    const at = `accounts.${i}`;
    if (!isObject(a)) return void problems.push(`${at}: must be an object (${ACCOUNT_SHAPE})`);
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

/** TOP's groups of settings that areas declare (settings.ts), by area. */
const settingsOf = (top: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(SETTING_GROUPS.filter((g) => g in top).map((g) => [g, top[g]]));

/**
 * The problems with a parsed machine config, one line per field; none when valid.
 * TOP is what JSON.parse gave.
 */
export function machineProblems(top: unknown): string[] {
  if (!isObject(top)) return ["the file must hold one JSON object"];
  const problems: string[] = [];
  problems.push(...machineSettingProblems(settingsOf(top)));
  for (const k of Object.keys(top))
    if (
      !SETTING_GROUPS.includes(k) &&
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
        "codexReview",
        "builder",
        "followReleases",
        "accountMode",
        "install",
      ].includes(k)
    )
      problems.push(`${k}: unknown key`);
  if ("flavor" in top && !FLAVORS.includes(top.flavor as string))
    problems.push(`flavor: must be one of ${FLAVORS.join(", ")}`);
  if ("accounts" in top) problems.push(...accountProblems(top.accounts));
  if (
    "lanes" in top &&
    !(Number.isInteger(top.lanes) && Number(top.lanes) >= 1 && Number(top.lanes) <= MAX_LANES)
  )
    problems.push(`lanes: must be a whole number from 1 to ${MAX_LANES} (the machine's lane cap)`);
  if ("followReleases" in top && typeof top.followReleases !== "boolean")
    problems.push("followReleases: must be true or false");
  if ("accountMode" in top && !ACCOUNT_MODES.includes(top.accountMode as string))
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
  if ("codexReview" in top) problems.push(...codexReviewProblems(top.codexReview));
  if ("builder" in top) problems.push(...builderProblems(top.builder));
  if (
    "headless" in top &&
    !(
      Array.isArray(top.headless) &&
      top.headless.every((k) => (HEADLESS_KINDS as readonly unknown[]).includes(k))
    )
  )
    problems.push(
      `headless: must be a list of ${HEADLESS_KINDS.slice(0, -1).join(", ")} and ${HEADLESS_KINDS.at(-1)} (the kinds started headless)`,
    );
  if (!Array.isArray(top.repos)) {
    problems.push("repos: must be a list of repos ({ path, work?, claudeConfigDir? })");
    return problems;
  }
  const seen = new Set<string>();
  top.repos.forEach((r, i) => {
    const at = `repos.${i}`;
    if (!isObject(r))
      return void problems.push(`${at}: must be an object ({ path, work?, claudeConfigDir? })`);
    for (const k of Object.keys(r))
      if (!["path", "work", "claudeConfigDir"].includes(k)) problems.push(`${at}.${k}: unknown key`);
    if (!absPath(r.path)) problems.push(`${at}.path: must be an absolute path (the repo's main checkout)`);
    else if (seen.has(resolve(String(r.path)))) problems.push(`${at}.path: lists ${r.path} twice`);
    else seen.add(resolve(String(r.path)));
    if ("work" in r && typeof r.work !== "boolean") problems.push(`${at}.work: must be true or false`);
    if ("claudeConfigDir" in r) {
      const c = r.claudeConfigDir;
      if (isObject(c)) {
        const roles = Object.entries(c);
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

/** Where the machine config is, or null when RISA_MACHINE_CONFIG is set empty (none). */
export function machineConfigPath(env: Env = process.env): string | null {
  if (env.RISA_MACHINE_CONFIG !== undefined)
    return env.RISA_MACHINE_CONFIG ? resolve(env.RISA_MACHINE_CONFIG) : null;
  return join(env.HOME || homedir(), MACHINE_DIR, MACHINE_NAME);
}

const ACCOUNT_MODES = ["balanced", "machine-locked"];

export type MachineRepo = {
  path: string;
  work?: boolean;
  claudeConfigDir?: string | Record<string, string>;
};
export type MachineAccount = { name: string; dir: string };
export type HeadlessKind = (typeof HEADLESS_KINDS)[number];

/**
 * Every kind Risa opens, each run headless (session.sh's kinds, and the dispatcher's push helper
 * under its own kind, `helper`); the one list, which headless.ts reads as its HEADLESS_KINDS. The
 * `headless` key is ignored.
 */
export const ALL_HEADLESS_KINDS = [
  "backlog",
  "inbox",
  "coordinator",
  "tender",
  "recovery",
  "hotfix",
  "plan",
  "prd",
  "slice",
  "side",
  "helper",
] as const;
export type Machine = {
  repos: MachineRepo[];
  path: string;
  flavor?: string;
  accounts?: MachineAccount[];
  headless?: HeadlessKind[];
  lanes?: number;
  tags?: string[];
  hub?: { url: string };
  usage?: MachineUsage;
  followReleases?: boolean;
  accountMode?: "balanced" | "machine-locked";
  install?: string[];
  sessions?: { permissionMode?: string; inboxModel?: string; landerModel?: string; tenderTools?: string };
  agents?: Partial<Record<AgentRole, { cli: AgentCli; model?: string; effort?: CodexEffort }>>;
  codexReview?: Partial<Record<CodexReviewType, boolean>>;
  builder?: { default?: boolean };
  /** The settings areas declare (settings.ts), by area; setting.ts reads one. */
  settings?: Record<string, unknown>;
};

/**
 * The machine config, checked; null when there is none (no file, or
 * RISA_MACHINE_CONFIG empty). Throws a MachineConfigError naming every problem.
 */
export function loadMachineConfig({
  path,
  env = process.env,
}: { path?: string | null; env?: Env } = {}): Machine | null {
  const file = path === undefined ? machineConfigPath(env) : path;
  if (!file) return null;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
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
    ...("codexReview" in raw ? { codexReview: raw.codexReview } : {}),
    ...("builder" in raw ? { builder: raw.builder } : {}),
    ...("followReleases" in raw ? { followReleases: raw.followReleases } : {}),
    ...("accountMode" in raw ? { accountMode: raw.accountMode } : {}),
    ...("install" in raw ? { install: raw.install } : {}),
    ...(SETTING_GROUPS.some((g) => g in raw) ? { settings: settingsOf(raw) } : {}),
  };
}

/**
 * The machine's account mode: `balanced` when unset or with no config.
 */
export function accountModeOf(machine: Machine | null): "balanced" | "machine-locked" {
  return machine?.accountMode ?? "balanced";
}

/**
 * The machine config's Claude accounts, the main one first; none without `accounts`.
 */
export const accountsOf = (machine: Machine | null): MachineAccount[] => machine?.accounts ?? [];

/**
 * The kinds the dispatcher starts headless: every kind, whatever the machine says (`headless` is
 * accepted and ignored).
 */
export const headlessKinds = (_machine?: Machine | null): string[] => [...ALL_HEADLESS_KINDS];

/**
 * The machine-wide cap on running orchestrator lanes (`lanes`); null without one: no cap.
 */
export const laneCapOf = (machine: Machine | null | undefined): number | null => machine?.lanes ?? null;

/**
 * The tags this machine offers placement (`tags`); none without them.
 */
export const tagsOf = (machine: Machine | null | undefined): string[] => machine?.tags ?? [];

/**
 * The permission mode Risa's sessions are given (`sessions.permissionMode`), `auto` without one.
 */
export const permissionModeOf = (machine: Machine | null | undefined): string =>
  machine?.sessions?.permissionMode ?? DEFAULT_PERMISSION_MODE;

/**
 * The model the inbox session opens on (`sessions.inboxModel`), INBOX_MODEL without one.
 */
export const inboxModelOf = (machine: Machine | null | undefined): string =>
  machine?.sessions?.inboxModel ?? INBOX_MODEL;

/**
 * The machine-wide model of a lander topic's orchestrator (`sessions.landerModel`), undefined
 * without one (dispatch/lander-model.ts gives the default).
 */
export const landerModelOf = (machine: Machine | null | undefined): string | undefined =>
  machine?.sessions?.landerModel;

/**
 * The tender's built-in tool list (`sessions.tenderTools`, its `--tools`), null without one: every tool.
 */
export const tenderToolsOf = (machine: Machine | null | undefined): string | null =>
  machine?.sessions?.tenderTools ?? null;

/**
 * The machine's install steps (RISA-1801): `install`, a list of commands run from the home
 * folder at the end of every `risa install`, after the projects' steps; `[]` without it.
 */
export const installStepsOf = (machine: Machine | null | undefined): string[] => machine?.install ?? [];

/** The variable that names the hub's URL over the machine config's `hub.url`. */
export const HUB_VAR = "RISA_HUB_URL";

/**
 * The hub's database URL: RISA_HUB_URL when set (empty: none), else `hub.url`, else null.
 */
export function hubUrlOf(machine: Machine | null | undefined, env: Env = process.env): string | null {
  if (env[HUB_VAR] !== undefined) return env[HUB_VAR] || null;
  return machine?.hub?.url ?? null;
}

/** A path with its symlinks resolved, when it exists. */
const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The machine config's entry for the repo whose main checkout is MAIN, or null. */
export function repoEntry(machine: Machine | null, main: string): MachineRepo | null {
  if (!machine) return null;
  const want = real(main);
  return machine.repos.find((r) => real(r.path) === want) ?? null;
}

/**
 * The Claude Code config folder the entry names for ROLE (its own, else `default`),
 * or for every role; null when it names none. For the host module (slice 7).
 */
export function claudeConfigDirOf(entry: MachineRepo | null, role?: string): string | null {
  const c = entry?.claudeConfigDir;
  if (!c) return null;
  if (typeof c === "string") return c;
  return (role && c[role]) || c.default || null;
}

/**
 * The work switch for the repo whose main checkout is MAIN, from the repo's risa.json values
 * (default: loadConfig's) and the machine config (default: loadMachineConfig's); WHY is what
 * decided it, in words.
 */
export function workSwitch({
  main,
  config,
  machine,
  env = process.env,
}: {
  main: string;
  config?: { tool?: { self?: unknown } };
  machine?: Machine | null;
  env?: Env;
}): { on: boolean; why: string } {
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
 * The one line a command that would start work prints when the switch is off; WHO is the
 * command (start, queue, plan, slice, dispatch).
 */
export const workOffLine = (who: string, sw: { why: string }): string =>
  `${who}: the work switch is off (${sw.why}); ${WORK_VAR}=1 turns it on for one shell or session`;

/** The main checkout of the repo DIR is in, or null outside one. */
export function mainOf(dir: string): string | null {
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
 * TOP is the checkout's root; MAIN, the repo's main checkout; FIND, a checkout's config
 * (config.ts configIn, which throws a ConfigError on both forms); EXISTS, a test's stand-in
 * for the disk, which sees the risa.json form only.
 */
export function configFor({
  top,
  main,
  exists,
  find,
}: {
  top: string;
  main: string;
  exists?: (path: string) => boolean;
  find?: (dir: string) => string | null;
}): string {
  const own = (dir: string): string | null =>
    exists?.(join(dir, CONFIG_NAME)) ? join(dir, CONFIG_NAME) : null;
  const look = find ?? (exists ? own : configIn);
  return look(top) ?? look(main) ?? join(main, CONFIG_NAME);
}

/** The root of the checkout DIR is in, or null outside one. */
function topOf(dir: string): string | null {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * What `machine.ts repo --cwd CWD` prints for a repo MACHINE lists: its main checkout and its
 * config, a line each; null when it isn't listed. Throws a ConfigError on both config forms.
 */
export function repoLines(machine: Machine | null, cwd: string): string | null {
  const main = mainOf(cwd);
  if (!main || !repoEntry(machine, main)) return null;
  return `${main}\n${configFor({ top: topOf(cwd) ?? main, main })}`;
}

/** Exits 2 with one `machine.mjs: …` line on a machine config that doesn't load. */
function loadOrExit(): Machine | null {
  try {
    return loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    process.stderr.write(`machine config: ${e.problems.join("; ")}\n`);
    return process.exit(2);
  }
}

const isMain = (): boolean => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/** The command line, ARGV after the script's path. */
export function main(argv: string[]): void {
  const [verb, ...args] = argv;
  const opt = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const usage = (): never => {
    console.error(
      "usage: machine.mjs check | repo --cwd <dir> | permission-mode | inbox-model | work --main <main> [--who <cmd>]",
    );
    return process.exit(2) as never;
  };
  if (verb === "check") {
    const git = gitFloorLine();
    if (git) {
      console.error(git);
      process.exit(2);
    }
    const m = loadOrExit();
    // A backup account's links (account-links.ts, loaded here: it imports this module).
    if (accountsOf(m).length)
      void import("./account-links.ts").then(({ linkProblems }) => {
        const { problems, notes } = linkProblems(m);
        for (const n of notes) console.log(`note: ${n}`);
        for (const p of problems) console.error(p);
        if (problems.length) process.exit(ACCOUNT_LINKS_EXIT);
      });
  } else if (verb === "repo") {
    const cwd = opt("--cwd") ?? usage();
    const m = loadOrExit();
    try {
      const lines = repoLines(m, cwd);
      if (lines === null) return process.exit(1);
      console.log(lines);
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
