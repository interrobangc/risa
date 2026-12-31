// The project config: .risa/config.json (the folder form) or risa.json at the root of
// the repo the tooling works on. Everything a repo tells the tooling about itself is in
// that one file: its name, what the tool's commands are called, its paths, branches,
// commands, hooks and inbox store (inbox.repo; inbox.planning keeps the backlog and
// archive there too: planningStore).
// This module is the only code that knows where the file lives. Node code calls
// loadConfig(); bash reads it through lib.sh's config_get, which runs `dump`
// here once per process and answers every later question from that copy.
//
//   node config.ts get <key>    one value (a list: one item per line). Exit 1 when
//                               the key is optional and not set, 2 on a key the
//                               shape doesn't have or a config that doesn't load.
//   node config.ts dump         every set value, one `key=value` line each (a
//                               list: key.0, key.1, …), for lib.sh
//   node config.ts check        loads it; prints `config ok: <file>`, else each
//                               problem and exit 2
//   node config.ts where [dir]  the config file in DIR (default: the current
//                               directory), for bash; exit 1 when it has none
//
// A checkout's config (configIn): .risa/config.json when that folder has one, else
// risa.json; both is an error naming both. The loaded `root` is the repo's root in
// either form (the folder's parent for .risa/config.json). The folder form finds its
// test rules and gates by name (RULE_FILES): an unset paths key is filled when its file is there.
//
// Where it lives: RISA_CONFIG (a file, or a .risa folder: its config.json; tests
// and sample projects set it), else the config of the checkout this file is in.
// A found RISA_CONFIG (equal to its mark RISA_CONFIG_FOUND, lib.sh's find_repo) is
// another checkout's when the current directory's checkout has a config of its own:
// that one wins (RISA-1356), so a slice worktree never reads its orchestrator's.
// When the tool is installed as a package (under node_modules) or runs from a release
// (a folder in $HOME/.risa/releases), that file is the tool's own config, not the
// project's: then it's the config of the checkout the current directory is in (a
// project importing the tool, running it in CI with no machine config, or a second
// repo run from a release), and the tool's own only outside one.
//
// The shape is SHAPE below, one line per key, so two slices never edit the same
// line, and the settings each area declares beside its code (settings.ts). A key ending in `?` is optional: the slice that builds what reads it
// sets it in risa.json. An unknown key is an error, so a typo can't hide.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isReleaseVersion } from "../shared/versions.ts";
import { SETTINGS, SETTING_GROUPS, nearestSetting } from "./settings.ts";

/** A valid config: the parsed file, its values typed by SHAPE when it loads, not here. */
type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

/** The file's name, here and nowhere else. */
export const CONFIG_NAME = "risa.json";
/** The folder form's folder at the repo's root, and its config file there. */
export const CONFIG_DIR = ".risa";
export const CONFIG_FILE = "config.json";

/** The context map's path from a checkout's root, spelled here once; context-map.ts re-exports it (RISA-2827). */
export const MAP_PATH = "docs/context-map.json";

/**
 * The paths a row's hot files never hold (RISA-2806, RISA-3325): the context map, MAP_PATH (the user,
 * ledger p202, 2026-12-07: easy to resolve, and `pnpm check` catches a bad merge), and the shared
 * lists topics only add lines to (the user, 2026-12-10): tsconfig.json, ci/test-times.json, the
 * lint and silent-catch lists and the context pairs; the later landing merges them. A project adds
 * its own with `hot.never` (neverHot). `prd set … hot=` drops them on write; every reader of a row's
 * hot files (liveHot: `prd list`, the dispatcher's overlap check, check-plan's) skips them, so a
 * row written before conflicts on them with nothing.
 */
export const NEVER_HOT = Object.freeze([
  MAP_PATH,
  "tsconfig.json",
  "ci/test-times.json",
  "loops/checks/lint-rules.ts",
  "loops/silent-catches.json",
  "loops/checks/context-pairs.json",
]);

/** NEVER_HOT and CONFIG's own additions (`hot.never`). */
export const neverHot = (config?: Config): readonly string[] => [...NEVER_HOT, ...(config?.hot?.never ?? [])];

/**
 * A row's hot files without NEVER (NEVER_HOT by default): a hot prefix that is a never-hot path,
 * or lies inside a never-hot folder, is dropped.
 */
export const liveHot = (hot: readonly string[] = [], never: readonly string[] = NEVER_HOT): string[] =>
  hot.filter((h) => !never.some((n) => h === n || h.startsWith(n.endsWith("/") ? n : `${n}/`)));

/**
 * The PR types `codexReview` switches (RISA-4567): a topic's wave, a fix topic's (a `standing`
 * row, or any topic named `fixes-…`) and a hotfix. The machine config's key has the same shape; landing/codex-types.ts reads both.
 */
export const CODEX_REVIEW_TYPES = ["topic", "fixTopic", "hotfix"] as const;
export type CodexReviewType = (typeof CODEX_REVIEW_TYPES)[number];

/** An id prefix (B, RISA, R2): the loader's type and backlogIds both test it with this. */
const ID_PREFIX = /^[A-Z][A-Z0-9]*$/;

/** Risa's checks a project can switch off with `checks.off` (checks/rule-checks.ts --project). */
export const CHECK_NAMES = Object.freeze(["line-limit", "runtime-deps", "tests-beside", "silent-catch"]);

const oneLine = (v: unknown): boolean =>
  typeof v === "string" && /^\S(.*\S)?$/.test(v) && !/[\n\r\t]/.test(v);

/** A value type: what it accepts, as a test and the words an error uses (`named`: the error names the value too). */
interface ValueType {
  ok: (v: unknown) => boolean;
  want: string;
  named?: boolean;
}

/** The value types, by the name SHAPE gives them. */
const TYPES = {
  slug: {
    ok: (v) => typeof v === "string" && /^[a-z][a-z0-9-]*$/.test(v),
    want: "a lowercase name (letters, digits and hyphens)",
  },
  text: { ok: oneLine, want: "one line of text" },
  command: { ok: oneLine, want: "a command (one line)" },
  plainCommand: {
    // What stands in quotes is a word's, but for what a double quote still lets the shell expand.
    ok: (v) => oneLine(v) && /^(?:[^'";&|()<>{}$`\\#]|'[^']*'|"[^"$`\\]*")+$/.test(String(v)),
    want: "one plain command (no `&&`, `cd … ;`, pipe, redirection or variable: name such a line as a script)",
  },
  path: {
    ok: (v) =>
      typeof v === "string" &&
      v !== "" &&
      !/[\s\\]/.test(v) &&
      v.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    want: "a path from the repo's root (no leading or trailing slash, no `.` or `..`)",
  },
  branch: {
    ok: (v) => typeof v === "string" && /^[A-Za-z0-9][\w.-]*(\/[\w.-]+)*$/.test(v),
    want: "a branch name",
  },
  prefix: {
    ok: (v) => typeof v === "string" && /^[a-z][a-z0-9-]*\/$/.test(v),
    want: "a branch prefix ending in a slash",
  },
  heading: {
    ok: (v) => oneLine(v) && /^#+ \S/.test(String(v)),
    want: "a Markdown heading (`## …`)",
  },
  item: {
    ok: (v) => typeof v === "string" && /^[^-]+-\d+$/.test(v) && ID_PREFIX.test(v.split("-")[0] ?? ""),
    want: "a backlog id (B-12)",
  },
  idPrefix: {
    ok: (v) => typeof v === "string" && ID_PREFIX.test(v),
    want: "an id prefix (capitals: B, RISA)",
  },
  flag: { ok: (v) => typeof v === "boolean", want: "true or false" },
  check: {
    ok: (v) => typeof v === "string" && CHECK_NAMES.includes(v),
    want: `one of Risa's checks (${CHECK_NAMES.join(", ")})`,
    named: true,
  },
  count: { ok: (v) => Number.isInteger(v) && Number(v) > 0, want: "a whole number above 0" },
  version: {
    ok: (v) => typeof v === "string" && isReleaseVersion(v),
    want: "a version (1.2.3)",
  },
} satisfies Record<string, ValueType>;

/** Whether V has the config's version shape (1.2.3): ship.ts's version check. */
export const isVersion = (v: unknown): boolean => TYPES.version.ok(v);

/**
 * The whole shape: a key, then its type. `?` after the type: optional. `[]`: a list
 * of that type, not empty, no repeats. `*` in a key: any lowercase name (a role).
 * Keep it one line per key, in the order risa.json lists them.
 */
export const SHAPE: [string, string][] = [
  // The project's name. The names shared between worktrees are built from it.
  ["name", "slug"],
  // The Risa version this repo expects (set at the move).
  ["risaVersion", "version?"],
  // What the tool's own commands are called here.
  ["tool.prd", "command"],
  ["tool.backlog", "command"],
  // True only in the tool's own repo: its work switch is off by default (machine.ts).
  ["tool.self", "flag?"],
  // The card gate on plans (default on): false turns it off in this project.
  ["planning.card", "flag?"],
  // Paths, from the repo's root.
  ["paths.backlog", "path"],
  // The trunk inbox: needed unless inbox.repo is set (then unread, and the loader fills it
  // as <paths.plans>/inbox.md when left out, so no reader goes without a value).
  ["paths.inbox", "path?"],
  ["paths.archive", "path"],
  ["paths.plans", "path"],
  ["paths.docs", "path"],
  ["paths.agentsDoc", "path"],
  ["paths.preferences", "path?"],
  // Read and ignored (RISA-2879: the prompt golden check is gone): the loader says so on
  // stderr and drops it. Removing the key is a breaking change for a project that sets it.
  ["paths.promptGolden", "path?"],
  ["paths.browserChecks", "path?"],
  ["paths.checksManifest", "path?"],
  ["paths.checkAreas", "path?"],
  ["paths.brakeList", "path?"],
  ["paths.quarantine", "path?"],
  ["paths.tierData", "path?"],
  ["paths.checkPlanRules", "path?"],
  // The migrations folder (default db/migrations): land refuses a clashing number there.
  ["paths.migrations", "path?"],
  // The project's tooling files and folders: a change only to these, Markdown and the tool's own
  // folders needs no check.
  ["paths.tooling", "path[]"],
  ["paths.judgment", "path[]?"],
  // Paths a topic's hot files never hold, beside NEVER_HOT (neverHot): files topics only add to.
  ["hot.never", "path[]?"],
  // A role's doc: additions read after the generic doc, or a replacement of it.
  ["roles.*.additions", "path?"],
  ["roles.*.replacement", "path?"],
  // A role's context limits in tokens (orchestrator, planner, backlog, inbox, tender; context-size.ts limitsFor).
  ["roles.*.context.soft", "count?"],
  ["roles.*.context.urgent", "count?"],
  ["roles.*.context.hard", "count?"],
  // What a role's sessions keep of the Claude Code load a managed session drops (roles/table.ts drops).
  ["roles.*.session.keep", "slug[]?"],
  // Branches.
  ["branches.trunk", "branch"],
  // Long-lived branches besides the trunk (none: the trunk is the only one, as in Risa's own repo).
  ["branches.protected", "branch[]?"],
  ["branches.prefixes.prd", "prefix"],
  ["branches.prefixes.slice", "prefix"],
  ["branches.prefixes.plan", "prefix"],
  ["branches.prefixes.hotfix", "prefix"],
  // The backlog file's own facts.
  ["backlog.prdsHeading", "heading"],
  // Backlog ids are <idPrefix>-<n> (B-12); backlogIds below builds the rest from it.
  ["backlog.idPrefix", "idPrefix"],
  // A prefix the project's ids had before (B, for items moved in from another project): a lookup
  // reads B-772 as RISA-772; new ids, headings and tags keep idPrefix.
  ["backlog.formerIdPrefix", "idPrefix?"],
  ["backlog.zoneOverflowItem", "item?"],
  // The topic CI files its failures under (the release tier's and dev's, ci blame and zone-file).
  ["backlog.ciFailureTopic", "slug?"],
  // The topic CI flakes are filed under; unset, fixes-test or fixes-tooling from the registry.
  ["backlog.flakeTopic", "slug?"],
  // A topic filing never lands in, and the topic its waiting items go to instead
  // (fixes-tooling → fixes-tooling-later): add and ci-file follow it, set prd= refuses (RISA-4346).
  ["backlog.redirects.*", "slug?"],
  // The project keeps no backlog session of its own: the one of Risa's own project serves it
  // (loops/config/shared-backlog.ts). Never beside tool.self, whose chat is the main one.
  ["backlog.shared", "flag?"],
  // The project's commands that the tool runs.
  ["commands.install", "command"],
  ["commands.check", "command"],
  ["commands.quickCheck", "command?"],
  // A command that runs the test files appended to it, and the project's check without its
  // tests (typecheck, lint, format; else commands.typecheck): a slice whose plan names its
  // Check files runs the two as its slice check, not the check hook (check-hook.sh).
  ["commands.testFile", "command?"],
  // A command that runs the tests the files appended to it affect: a slice with no Check
  // field runs it on its changed files after staticCheck, not the check hook (RISA-1254).
  ["commands.affectedTests", "command?"],
  ["commands.staticCheck", "command?"],
  ["commands.projectTests", "command?"],
  ["commands.typecheck", "command"],
  ["commands.typegen", "command"],
  // Lints the whole checkout: an unsynced landing runs it on the temporary merge when dev
  // brought only files of `"unsynced": "lint"` rules (none: such a landing syncs).
  ["commands.lint", "command?"],
  // Commands the prompts name: the tooling tests (else the check), the log (else git's) and
  // the docs' size budget (else none).
  ["commands.toolingTests", "command?"],
  // The project's own checks that are light, each as typed: with anything after it, one never waits for the
  // check queue, in a job or a session's shell (testing/heavy-command.ts).
  ["commands.light", "command[]?"],
  // The project's own commands that are heavy though their words don't tell (a script that boots a simulator),
  // each one plain command: with anything after it, it waits for the check queue as a build does.
  ["commands.heavy", "plainCommand[]?"],
  ["commands.log", "command?"],
  ["commands.docBudget", "command?"],
  // Formats the files named after it in place; the slice prompt has a slice run it on its
  // changed files before a check (none: no such line).
  ["commands.format", "command?"],
  ["commands.datastoreStart", "command"],
  ["commands.datastoreReset", "command"],
  ["commands.datastoreSeed", "command"],
  // Turns on the repo's git hooks in a new worktree (none: the tool sets no hooks).
  ["commands.hooksInstall", "command?"],
  // The line limit for a code file (lineLimit below; 600 when unset): lines:check fails a new
  // file over it and warns on one a change pushes past it.
  ["checks.lineLimit", "count?"],
  // Risa's checks the project switches off (CHECK_NAMES): checks/rule-checks.ts --project skips each.
  ["checks.off", "check[]?"],
  // The env file a stack keeps the dev server's port in (WEB_PORT), which the slice prompt names.
  ["stack.portEnv", "path?"],
  // A worktree's check build (a production build the browser checks run on), which
  // reclaim frees when its server is down and git tracks none of it (none: reclaim skips builds).
  ["stack.checkBuild", "path?"],
  // The test projects the tool's own test runner names.
  ["testProjects.tooling", "text[]?"],
  ["testProjects.browserHarness", "text?"],
  // The project's scripts that the tool calls.
  ["hooks.check", "command?"],
  ["hooks.stackUp", "command?"],
  ["hooks.stackDown", "command?"],
  ["hooks.stackStatus", "command?"],
  ["hooks.stackReady", "command?"],
  ["hooks.stackStop", "command?"],
  ["hooks.stackStart", "command?"],
  // Called with a worktree's path (stack.sh reset, after its own checks): wipes that stack's
  // data, then migrates, seeds and starts it again; its facts as key=value lines (RISA-1385).
  ["hooks.stackReset", "command?"],
  ["hooks.stackEngine", "command?"],
  ["hooks.stackLeftovers", "command?"],
  ["hooks.serve", "command?"],
  // Called with a checkout's path: exits 0 when its stack's migrations are current, else
  // non-zero with a line naming what's missing; serve and the browser checks then refuse.
  ["hooks.migrationsBehind", "command?"],
  ["hooks.testDb", "command?"],
  ["hooks.lease", "command?"],
  ["hooks.browser", "command?"],
  ["hooks.checkAreas", "command?"],
  ["hooks.docBudget", "command?"],
  // Called with a scratch tree (the trunk with a would-be quarantine entry): exits 0 when the
  // project's own stale-entry check accepts its list; else `ci file` lists nothing (RISA-2702).
  ["hooks.quarantineCheck", "command?"],
  // How to try a landing and what the main checkout needs after one (landing/ready.sh, landing/land.sh).
  ["hooks.landing", "command?"],
  // A builder's landing (landing/check-and-land.ts), each called with the worktree's path and the
  // trunk: landPrepare may change the branch after the sync, before the migration and static
  // checks, and what it changed is committed; landCheck runs beside the checks and changes
  // nothing. Non-zero stops the landing.
  ["hooks.landPrepare", "command?"],
  ["hooks.landCheck", "command?"],
  // Run in the main checkout once a landing of any kind is in the trunk, with its branch, commit and the trunk
  // (landing/land-after-acts.ts): a failure is told, and undoes nothing.
  ["hooks.landed", "command?"],
  // A ship's phases, each called with the version (ship.ts): its checks, its steps, its smoke test, who it tells.
  ["hooks.shipCheck", "command?"],
  ["hooks.ship", "command?"],
  ["hooks.shipSmoke", "command?"],
  ["hooks.shipNotify", "command?"],
  // Run in the main checkout at the end of every `risa install` without --no-link
  // (fleet/install-hooks.ts); and, in a `risa upgrade`'s worktree, its post-upgrade check.
  ["hooks.install", "command?"],
  ["hooks.postUpgrade", "command?"],
  // The package.json dependency that carries Risa's commit pin (`risa pin`), if any.
  ["pin.package", "text?"],
  // The Claude Code config folder this project's sessions use (absolute, or ~/…; none: Claude
  // Code's default). RISA_CLAUDE_CONFIG_DIR and the machine config come first (host.ts).
  ["claude.configDir", "text?"],
  // The boundary lint: the project's own folders, which no core file may name.
  ["boundary.appPaths", "path[]?"],
  // The inbox store (loops/store/private-store-read.ts and private-store-write.ts): a private repo's git URL, and this project's
  // file there (default <name>.md). With it set, the inbox is the store's, not paths.inbox.
  ["inbox.repo", "text?"],
  ["inbox.file", "path?"],
  // The planning store (planningStore, backlog/storage/homes.ts): true keeps the backlog
  // and archive in the inbox store, `<store>/backlog.md` and `<store>/backlog-archive.md`.
  ["inbox.planning", "flag?"],
  // The model the dispatcher gives a lander topic's orchestrator (fix-lander, RISA-1884;
  // build/lander-model.ts): over the machine's `sessions.landerModel`; none and neither: opus.
  ["lander.model", "text?"],
  // Which PR types ask for a Codex review, each on unless set here or in the machine config's
  // `codexReview` (this one wins, type by type; landing/codex-types.ts).
  ["codexReview.topic", "flag?"],
  ["codexReview.fixTopic", "flag?"],
  ["codexReview.hotfix", "flag?"],
  // The topic CodeRabbit's findings on merged PRs are filed in (RISA-4756): set, each landing through a PR files
  // the new ones of the last few; unset, only `coderabbit findings --file` does, in fixes-bug-later
  // (landing/coderabbit-findings.ts).
  ["codeRabbit.topic", "slug?"],
  // `true`: a landing whose merge with a moved trunk is free of conflicts and passes its type check lands
  // with no sync and no second test run, whatever the trunk brought (RISA-5785; landing/tip-judge.ts
  // broughtSays). Off: it syncs and tests again over a file both changed or a risky one.
  ["landing.skipRetest", "flag?"],
  // `true`: a code review sends work back only for a real fault, reads it twice at most, three times where it
  // touches sign-in, saved data, privacy or a delete, and only its likely follow-ups become items (RISA-6229;
  // review/code-area.ts, review/rounds.ts, landing/file-findings.ts).
  ["landing.shortReviews", "flag?"],
  // Whether new topics and fix topics get a builder (RISA-4691): on unless set here or in the
  // machine config's `builder.default` (this one wins; commands/builder-default.ts).
  ["builder.default", "flag?"],
  // A service the project runs on a machine that opts in (jobs/service-config.ts, ~/.risa/services.json):
  // its command (required in a declared service, which jobs/service-config.ts checks), its health
  // check, the prechecks it waits on, its env lines (`NAME=template`, with {port}, {origin},
  // {main} and {name}) and the preflight a landing's restart runs first.
  ["services.*.command", "command?"],
  ["services.*.health", "command?"],
  ["services.*.needs", "command[]?"],
  ["services.*.env", "text[]?"],
  ["services.*.preflight", "command?"],
  // The settings each area declares in its own settings.json (settings.ts): never listed here.
  ...SETTINGS.map((s): [string, string] => [s.key, `${s.type}?`]),
];

/** A problem with the config: `problems` has one line per field. */
export class ConfigError extends Error {
  problems: string[];
  /** "ENOENT" only for a config file that isn't there (loadConfig), else undefined. */
  code: string | undefined;
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.name = "ConfigError";
    this.problems = problems;
    this.code = undefined;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** SPEC (a SHAPE type) taken apart. */
const parseType = (spec: string): { optional: boolean; list: boolean; type: ValueType } => {
  const optional = spec.endsWith("?");
  const bare = optional ? spec.slice(0, -1) : spec;
  const list = bare.endsWith("[]");
  return { optional, list, type: TYPES[(list ? bare.slice(0, -2) : bare) as keyof typeof TYPES] };
};

/** Whether the key's parts are the first parts of the shape's pattern (`*`: any name). */
const partsMatch = (want: string[], have: string[]): boolean =>
  have.every((part, i) => (want[i] === "*" ? TYPES.slug.ok(part) : want[i] === part));

/** The shape's line for a key (a.b.c), or undefined. */
const shapeOf = (key: string): [string, string] | undefined => {
  const have = key.split(".");
  return SHAPE.find(
    ([pattern]) => pattern.split(".").length === have.length && partsMatch(pattern.split("."), have),
  );
};

/** Whether some shape key lies under this one (so it is a group, not a value). */
const isGroup = (key: string): boolean => {
  const have = key.split(".");
  return SHAPE.some(
    ([pattern]) => pattern.split(".").length > have.length && partsMatch(pattern.split("."), have),
  );
};

/** The words refusing KEY: in an area's settings, with the nearest known one. */
const unknownKey = (key: string): string => {
  const nearest = SETTING_GROUPS.includes(key.split(".")[0] ?? "") ? nearestSetting(key) : undefined;
  return `${key}: unknown key${nearest ? ` (did you mean ${nearest}?)` : ""}`;
};

/** The problems with GROUPS, an object of settings a machine sets (`{ jobs: { … } }`), one line per field. */
export function machineSettingProblems(groups: Record<string, unknown>): string[] {
  return leaves(groups).flatMap(([key, value]) => {
    const setting = SETTINGS.find((s) => s.key === key);
    if (!setting) return [isGroup(key) ? `${key}: must be a group of keys` : unknownKey(key)];
    if (!setting.machine) return [`${key}: a project's setting: set it in the project's config`];
    const { type } = parseType(setting.type);
    return type.ok(value) ? [] : [`${key}: must be ${type.want}`];
  });
}

/** Every value in the parsed file as [key, value], groups walked, lists kept whole. */
function leaves(raw: unknown, prefix = ""): [string, unknown][] {
  if (!isObject(raw)) return [[prefix, raw]];
  return Object.entries(raw).flatMap(([k, v]): [string, unknown][] => {
    const key = prefix ? `${prefix}.${k}` : k;
    return isObject(v) && isGroup(key) ? leaves(v, key) : [[key, v]];
  });
}

/** One line per loop among the config's `backlog.redirects`, naming its topics: no filing could land (RISA-4535). */
function redirectLoops(found: [string, unknown][]): string[] {
  const group = "backlog.redirects.";
  const redirects = new Map(
    found.filter(([key]) => key.startsWith(group)).map(([key, to]) => [key.slice(group.length), to]),
  );
  const walked = new Set<unknown>();
  const problems: string[] = [];
  for (const start of redirects.keys()) {
    const path: unknown[] = [];
    let topic: unknown = start;
    while (redirects.has(topic as string) && !walked.has(topic)) {
      walked.add(topic);
      path.push(topic);
      topic = redirects.get(topic as string);
    }
    // Back on this walk's own path: a loop. On an earlier walk's: told there, or none.
    const at = path.indexOf(topic);
    if (at >= 0)
      problems.push(`backlog.redirects: must not loop (${[...path.slice(at), topic].join(" → ")})`);
  }
  return problems;
}

/** RAW without the keys no shape names, nor a group left with none: another project's config as this release knows it. */
function knownKeys(raw: Record<string, unknown>, prefix = ""): Record<string, unknown> {
  const kept = Object.entries(raw).flatMap(([k, v]): [string, unknown][] => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (shapeOf(key)) return [[k, v]];
    if (!isGroup(key)) return [];
    if (!isObject(v)) return [[k, v]];
    const group = knownKeys(v, key);
    return Object.keys(group).length ? [[k, group]] : [];
  });
  return Object.fromEntries(kept);
}

/** The problems with a parsed config (RAW: what JSON.parse gave), one line per field; none when it is valid. */
export function configProblems(raw: unknown): string[] {
  if (!isObject(raw)) return ["the file must hold one JSON object"];
  const problems: string[] = [];
  const found = leaves(raw);
  const has = new Map(found);
  for (const [key, value] of found) {
    const line = shapeOf(key);
    if (!line) {
      problems.push(isGroup(key) ? `${key}: must be a group of keys` : unknownKey(key));
      continue;
    }
    const { list, type } = parseType(line[1]);
    if (list) {
      if (!Array.isArray(value) || value.length === 0)
        problems.push(`${key}: must be a list of at least one: ${type.want}`);
      else {
        value.forEach((v, i) => {
          if (!type.ok(v))
            problems.push(
              `${key}.${i}: must be ${type.want}${type.named ? `, not ${JSON.stringify(v)}` : ""}`,
            );
        });
        if (new Set(value).size !== value.length) problems.push(`${key}: lists a value twice`);
      }
    } else if (!type.ok(value)) problems.push(`${key}: must be ${type.want}`);
  }
  for (const [pattern, spec] of SHAPE)
    if (!parseType(spec).optional && !pattern.includes("*") && !has.has(pattern))
      problems.push(`${pattern}: missing`);
  // A role has additions or a replacement, never both.
  for (const [key] of found) {
    const role = /^roles\.([^.]+)\.additions$/.exec(key)?.[1];
    if (role && has.has(`roles.${role}.replacement`))
      problems.push(`roles.${role}: give additions or a replacement, not both`);
  }
  // A role keeps only what a managed session drops (roles/table.ts).
  for (const [key, value] of found)
    if (/^roles\.[^.]+\.session\.keep$/.test(key) && Array.isArray(value))
      value.forEach((v, i) => {
        if (!["connectors", "plugins", "skills"].includes(v))
          problems.push(`${key}.${i}: must be connectors, plugins or skills`);
      });
  // A role's context limits rise: urgent not below soft, hard not below urgent (else soft).
  for (const [key, value] of found) {
    const [, role, limit] = /^roles\.([^.]+)\.context\.(urgent|hard)$/.exec(key) ?? [];
    if (!role || typeof value !== "number") continue;
    const lower = (limit === "hard" ? ["urgent", "soft"] : ["soft"]).find(
      (k) => typeof has.get(`roles.${role}.context.${k}`) === "number",
    );
    if (lower && value < Number(has.get(`roles.${role}.context.${lower}`)))
      problems.push(`${key}: must not be below roles.${role}.context.${lower}`);
  }
  const trunk = has.get("branches.trunk");
  const guarded = has.get("branches.protected");
  if (Array.isArray(guarded) && guarded.includes(trunk))
    problems.push("branches.protected: must not list the trunk");
  const idPrefix = has.get("backlog.idPrefix");
  if (has.has("backlog.formerIdPrefix") && has.get("backlog.formerIdPrefix") === idPrefix)
    problems.push("backlog.formerIdPrefix: must differ from backlog.idPrefix");
  if (has.has("backlog.shared") && has.get("tool.self") === true)
    problems.push("backlog.shared: not beside tool.self, whose backlog chat is the main one");
  problems.push(...redirectLoops(found));
  // The trunk inbox is needed unless the store holds the inbox.
  if (!has.has("paths.inbox") && !has.has("inbox.repo")) problems.push("paths.inbox: missing");
  // The inbox group needs its repo; its file is a name at the store's root.
  if (isObject(raw.inbox) && !has.has("inbox.repo")) problems.push("inbox.repo: missing");
  const storeFile = has.get("inbox.file");
  if (typeof storeFile === "string" && !/^[\w][\w.-]*\.md$/.test(storeFile))
    problems.push("inbox.file: must be a file name ending in .md (no folder)");
  // The planning store is a folder named for the project's store name, beside the
  // research notes' folder.
  if (has.has("inbox.planning") && !has.has("inbox.repo")) problems.push("inbox.planning: needs inbox.repo");
  if (has.get("inbox.planning") === true) {
    const named = typeof storeFile === "string" ? storeFile : `${has.get("name")}.md`;
    const folder = named.replace(/\.md$/, "");
    if (folder === "research")
      problems.push("inbox.planning: a project named research can't keep its backlog in the store");
    // Each planning project's landing reports live in to-test-<its folder>.
    if (folder.startsWith("to-test-"))
      problems.push(
        "inbox.planning: a planning folder can't start with to-test-, which a project's landing reports use",
      );
  }
  const prefixes = found.filter(([key]) => key.startsWith("branches.prefixes.")).map(([, v]) => v);
  if (new Set(prefixes).size !== prefixes.length)
    problems.push("branches.prefixes: two kinds share a prefix");
  return problems;
}

/**
 * The root of the checkout DIR is in (the nearest folder holding `.git`, a folder
 * or a worktree's file), or null outside one. No git call: it runs on every load.
 */
export function checkoutRoot(dir: string): string | null {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * The config file in DIR: `<dir>/.risa/config.json` when it exists, else
 * `<dir>/risa.json` when it exists, else null. Both: a ConfigError naming both.
 */
export function configIn(dir: string): string | null {
  const folder = join(resolve(dir), CONFIG_DIR, CONFIG_FILE);
  const file = join(resolve(dir), CONFIG_NAME);
  const hasFolder = existsSync(folder);
  const hasFile = existsSync(file);
  if (hasFolder && hasFile) throw new ConfigError([`${folder} and ${file}: two project configs; keep one`]);
  return hasFolder ? folder : hasFile ? file : null;
}

/** Whether PATH is a folder. */
const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: no such path: not a folder
    return false;
  }
};

/** PATH with its symlinks resolved, or as given when it doesn't exist. */
const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * Whether TOOLROOT is an installed copy of the tool, not a checkout being worked on:
 * a package (under node_modules) or a release (a folder in HOME's .risa/releases, or in any
 * `.risa/releases`: a test's own HOME isn't the one that holds it, RISA-5343).
 * No fleet/pin.ts here: it imports this module.
 */
const installed = (toolRoot: string, home: string | undefined): boolean => {
  if (resolve(toolRoot).split(sep).includes("node_modules")) return true;
  const holder = dirname(real(toolRoot));
  return (
    holder.endsWith(join(sep, ".risa", "releases")) ||
    (!!home && holder === real(join(home, ".risa", "releases")))
  );
};

/**
 * The config of CWD's checkout when FILE (a found config: RISA_CONFIG equal to its
 * mark) belongs to another checkout and CWD's has one of its own, else null (FILE
 * stands): a session started in one worktree carries its found config into another,
 * a slice agent's shell its orchestrator's (RISA-1356). Both forms there: null, and
 * the found one stands. lib.sh's find_repo re-finds the same way.
 */
export function ownConfigElsewhere(file: string, cwd: string): string | null {
  const top = checkoutRoot(cwd);
  if (!top) return null;
  let owner = dirname(file);
  if (basename(owner) === CONFIG_DIR) owner = dirname(owner);
  if (real(owner) === real(top)) return null;
  try {
    return configIn(top);
  } catch {
    // fallback: two configs there: the found one stands
    return null;
  }
}

/**
 * Where the config is: RISA_CONFIG (a file, or a .risa folder: its config file;
 * a found one, equal to RISA_CONFIG_FOUND, gives way to CWD's own: ownConfigElsewhere),
 * else the config of the tool's own checkout (configIn; risa.json there when it has
 * none), unless the tool is an installed package or a release (env's HOME): then
 * CWD's checkout's when it has one. TOOLROOT: the tool's own folder (tests pass one).
 */
export function configPath(
  env: Env = process.env,
  cwd: string = process.cwd(),
  toolRoot: string = join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
): string {
  if (env.RISA_CONFIG) {
    const named = resolve(env.RISA_CONFIG);
    const file = isDir(named) ? join(named, CONFIG_FILE) : named;
    if (env.RISA_CONFIG !== env.RISA_CONFIG_FOUND) return file;
    return ownConfigElsewhere(file, cwd) ?? file;
  }
  if (installed(toolRoot, env.HOME)) {
    const root = checkoutRoot(cwd);
    const found = root && configIn(root);
    if (found) return found;
  }
  refuseTestEscape(toolRoot);
  return configIn(toolRoot) ?? join(toolRoot, CONFIG_NAME);
}

/**
 * The global the tests' setup (test-support/test-setup.mjs) puts the checkout they run from
 * under, in the test process; its children carry the same root as RISA_TEST_TOOL_ROOT
 * (test-env.mjs hermeticEnv and childEnv, RISA-4212). The global wins when set: a test that
 * turns the guard off sets it to "".
 */
export const TEST_TOOL_ROOT_KEY = Symbol.for("risa.testToolRoot");

/**
 * Under the tests (TEST_TOOL_ROOT_KEY in the test process, RISA_TEST_TOOL_ROOT in a child's
 * env), throws when the config would be the checkout's own: a call or a child of the tool
 * with no RISA_CONFIG would read the real project's config, and through it the real hub, main
 * checkout and dispatcher (RISA-4206, RISA-4212). A temp copy of loops/ is another root, its
 * config its fixture's. Pure path tests set the global to "".
 */
function refuseTestEscape(toolRoot: string): void {
  const own = (globalThis as Record<symbol, unknown>)[TEST_TOOL_ROOT_KEY] ?? process.env.RISA_TEST_TOOL_ROOT;
  if (typeof own !== "string" || !own || real(toolRoot) !== real(own)) return;
  throw new ConfigError([
    `${join(toolRoot, CONFIG_NAME)}: a test reached the checkout's own config through an env with no RISA_CONFIG; pass the test's env (process.env) or a RISA_CONFIG of its own (RISA-4206)`,
  ]);
}

interface LoadOptions {
  path?: string;
  env?: Env;
  /**
   * PATH may be another project's config, only read here: a key this release doesn't know is then passed over, as
   * that project may run a newer one (RISA-6254). In the command's own project's it stays refused.
   */
  peer?: boolean;
}

/** A loaded config. */
interface LoadedConfig {
  config: Config;
  /** Its file. */
  path: string;
  /** The repo root its paths start from: the folder's parent for `.risa/config.json`, else the file's folder. */
  root: string;
}

/** The config, checked. Throws a ConfigError naming every missing or wrong field. */
export function loadConfig({ path, env = process.env, peer = false }: LoadOptions = {}): LoadedConfig {
  const file = path ?? configPath(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    const missing = new ConfigError([
      `${file}: no project config (${CONFIG_NAME}) there; a repo's is ${CONFIG_DIR}/${CONFIG_FILE} or ${CONFIG_NAME}`,
    ]);
    // A file that isn't there is the one ConfigError with a code (RISA-3657).
    if ((e as NodeJS.ErrnoException | null)?.code === "ENOENT") missing.code = "ENOENT";
    throw missing;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError([`${file}: not JSON (${e instanceof Error ? e.message : e})`]);
  }
  let problems = configProblems(raw);
  if (problems.length && peer && isObject(raw) && !isOwnConfig(file, env)) {
    raw = knownKeys(raw);
    problems = configProblems(raw);
  }
  if (problems.length) throw new ConfigError(problems.map((p) => `${file}: ${p}`));
  const root = rootOf(file);
  const config = withTrunkInbox(
    withoutIgnored(raw, file, () => path === undefined || isOwnConfig(file, env)),
  );
  return { config: root === dirname(file) ? config : withRuleFiles(config, root), path: file, root };
}

/**
 * Whether FILE is the config of the project the command runs in (configPath's), not
 * another fleet project's a command reads (a peer, the fleet's queue): only its own
 * config's ignored keys are told; another's are told by its own commands (RISA-3088).
 * Own means the same repo (its common git dir), so the config of another worktree of
 * the project's repo, or its main checkout's, is its own too (RISA-3102).
 */
function isOwnConfig(file: string, env: Env): boolean {
  try {
    const own = configPath(env);
    if (real(own) === real(file)) return true;
    const ownRepo = repoOf(own);
    return ownRepo !== null && ownRepo === repoOf(file);
  } catch (e) {
    if (toldUnsure.has(file)) return false;
    toldUnsure.add(file);
    process.stderr.write(
      `${file}: could not tell whether it is this project's config (${e instanceof Error ? e.message : e}); its ignored keys go untold\n`,
    );
    return false;
  }
}

/**
 * The common git dir of the repo config FILE is in (a worktree's and its main
 * checkout's are one), or null outside a checkout: that case is expected. No git call:
 * the `.git` folder, or a worktree's `.git` file and its gitdir's `commondir`.
 */
function repoOf(file: string): string | null {
  const top = checkoutRoot(dirname(file));
  if (!top) return null;
  const dotGit = join(top, ".git");
  if (isDir(dotGit)) return real(dotGit);
  const line = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"));
  if (!line?.[1]) throw new Error(`${dotGit}: no gitdir line`);
  const gitDir = resolve(top, line[1].trim());
  const common = join(gitDir, "commondir");
  return real(existsSync(common) ? resolve(gitDir, readFileSync(common, "utf8").trim()) : gitDir);
}

/** The config files already told their ignored keys, so a process says it once each. */
const toldIgnored = new Set<string>();

/** The config files already traced as not known own or not, so a process says it once each (RISA-3118). */
const toldUnsure = new Set<string>();

/**
 * RAW (a valid config, FILE its path) without the keys read and ignored (paths.promptGolden, RISA-2879), as a
 * copy, with one stderr line per file the first time when TELL says it is the command's
 * own config: the key is still valid, so a project that sets it loads.
 */
function withoutIgnored(raw: Config, file: string, tell: () => boolean): Config {
  if (raw.paths.promptGolden === undefined) return raw;
  if (!toldIgnored.has(file) && tell()) {
    toldIgnored.add(file);
    process.stderr.write(
      `${file}: paths.promptGolden is ignored: the prompt golden check is gone (RISA-2879); remove the key\n`,
    );
  }
  const { promptGolden: _ignored, ...paths } = raw.paths;
  return { ...raw, paths };
}

/**
 * A valid config with `paths.inbox` set: as given, else (a store holds the inbox) a copy
 * with `<paths.plans>/inbox.md`, which nothing reads while `inbox` is set.
 */
const withTrunkInbox = (raw: Config): Config =>
  raw.paths.inbox === undefined
    ? { ...raw, paths: { ...raw.paths, inbox: `${raw.paths.plans}/inbox.md` } }
    : raw;

/**
 * The test rules and gates the folder form finds by name: an unset key of these is
 * `.risa/<name>` when that file exists. A set key wins; risa.json gets none.
 */
export const RULE_FILES = [
  ["tierData", "tiers.json"],
  ["checkPlanRules", "check-plan.json"],
  ["brakeList", "brake-list.txt"],
  ["quarantine", "quarantine.txt"],
] as const;

/**
 * A folder-form config (ROOT: its repo's root) with RULE_FILES' defaults filled in, as a
 * copy (the parse is never changed).
 */
function withRuleFiles(raw: Config, root: string): Config {
  const paths = { ...raw.paths };
  for (const [key, name] of RULE_FILES) {
    const rel = `${CONFIG_DIR}/${name}`;
    if (paths[key] === undefined && existsSync(join(root, rel))) paths[key] = rel;
  }
  return { ...raw, paths };
}

/** The repo root a config file's paths start from. */
const rootOf = (file: string): string =>
  basename(file) === CONFIG_FILE && basename(dirname(file)) === CONFIG_DIR
    ? dirname(dirname(file))
    : dirname(file);

/** process.exit, typed: types/node-shim.d.ts gives `any`, so a call of it ends no path. */
function exit(code: number): never {
  return process.exit(code) as never;
}

/**
 * loadConfig for a command: a config that doesn't load prints one `<who>: …` line
 * (every problem on it; WHO: the command's name, as backlog) and exits 2, never a Node
 * stack at import.
 */
export function loadConfigOrExit(who: string, opts?: LoadOptions): LoadedConfig {
  try {
    return loadConfig(opts);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    process.stderr.write(`${who}: ${e.problems.join("; ")}\n`);
    exit(2);
  }
}

/**
 * The command Node was started on, by its file's name without .js, .mjs, .cjs or .ts
 * (open-session for open-session.mjs), else FALLBACK: a module that loads the config
 * at import names its importer, not itself, on a broken config.
 */
export const commandName = (fallback: string): string =>
  (process.argv[1] ?? "")
    .split("/")
    .pop()
    ?.replace(/\.([cm]?js|ts)$/, "") || fallback;

/** Every set value as `key=value` lines' pairs: a list gives key.0, key.1, …. */
export function flatten(config: Config): [string, string][] {
  return leaves(config).flatMap(([key, value]): [string, string][] =>
    Array.isArray(value) ? value.map((v, i) => [`${key}.${i}`, String(v)]) : [[key, String(value)]],
  );
}

/**
 * The config keys naming CI's lists, the trunk's to own (a sync takes them: commands/arms-checkout.ts's
 * sync; a go carries past them: landing's ciListPaths). The one copy: lib.sh reads it
 * from `dump` (its `_ciListKeys` lines), so the shell's list can't drift (RISA-2717).
 */
export const CI_LIST_KEYS = Object.freeze(["paths.brakeList", "paths.quarantine"]);

/**
 * The config keys naming the files sync's drift test skips (landing/trunk-drift.ts's trunkDrift): the
 * backlog's files, which backlog commits change on the trunk, and CI's lists. The one copy:
 * landing-lib.sh reads it from `dump` (its `_driftSkipKeys` lines), and land's carry check
 * (landing's driftSkipped) treats a change to these alone as sync does: nothing to
 * review (RISA-3065).
 */
export const DRIFT_SKIP_KEYS = Object.freeze([
  "paths.backlog",
  "paths.inbox",
  "paths.archive",
  ...CI_LIST_KEYS,
]);

/**
 * What `config.ts dump` prints, for lib.sh's config_load (rotate-facts.ts start gives it too).
 * _path: the config's own file, for lib.sh's stack_hook; _root: the repo root its paths start
 * from; _ciListKeys: CI_LIST_KEYS, for lib.sh's ci_lists (none a config key); _driftSkipKeys:
 * DRIFT_SKIP_KEYS, for landing-lib.sh's drift_skipped.
 */
export const dumpText = (loaded: LoadedConfig): string =>
  [
    `_path=${loaded.path}`,
    `_root=${loaded.root}`,
    ...CI_LIST_KEYS.map((k, i) => `_ciListKeys.${i}=${k}`),
    ...DRIFT_SKIP_KEYS.map((k, i) => `_driftSkipKeys.${i}=${k}`),
    ...flatten(loaded.config).map(([k, v]) => `${k}=${v}`),
  ].join("\n");

/**
 * One key's (a.b.c) value. `known` false: the shape has no such key; no `value`: optional
 * and not set.
 */
export function getValue(config: Config, key: string): { known: boolean; value?: string | string[] } {
  if (!shapeOf(key)) return { known: false };
  let at: unknown = config;
  for (const part of key.split(".")) at = isObject(at) ? at[part] : undefined;
  if (at === undefined) return { known: true };
  return { known: true, value: Array.isArray(at) ? at.map(String) : String(at) };
}

/**
 * What `config.ts get KEY` prints and its exit code: the value (a list one item a line)
 * and 0; `not set` on stderr and 1; `no key` on stderr and 2.
 */
export function getOutput(config: Config, key: string): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  const got = getValue(config, key);
  if (!got.known) return { code: 2, stdout: "", stderr: `${CONFIG_NAME}: no key ${key}\n` };
  if (got.value === undefined) return { code: 1, stdout: "", stderr: `${CONFIG_NAME}: ${key} is not set\n` };
  return { code: 0, stdout: `${[got.value].flat().join("\n")}\n`, stderr: "" };
}

/** The default line limit for a code file (checks.lineLimit). */
export const LINE_LIMIT = 600;

/** The line limit for a code file: `checks.lineLimit`, else 600 (checks/line-limit.ts's check). */
export function lineLimit(config: Config): number {
  return config.checks?.lineLimit ?? LINE_LIMIT;
}

/**
 * The backlog's ids, from the config's prefix: `<prefix>-<n>` (B-12, RISA-772).
 * The one place that knows their form; the backlog tools build every id, heading,
 * tag and lookup from it. With a former prefix (backlog.formerIdPrefix), a lookup
 * reads a former id as its own (B-772 is RISA-772); nothing new is made with it.
 * Throws a ConfigError on a prefix the loader would refuse. CONFIG: by default this repo's.
 */
export function backlogIds(config: Config = loadConfig().config) {
  const { idPrefix, formerIdPrefix } = config.backlog ?? {};
  for (const [key, value] of [
    ["idPrefix", idPrefix],
    ["formerIdPrefix", formerIdPrefix],
  ])
    if ((key === "idPrefix" || value !== undefined) && !TYPES.idPrefix.ok(value))
      throw new ConfigError([`backlog.${key}: must be ${TYPES.idPrefix.want}`]);
  const prefix = `${idPrefix}-`;
  /** A regular expression's source for one id (the prefix is capitals and digits, nothing to escape). */
  const pattern = `${prefix}\\d+`;
  const whole = new RegExp(`^${pattern}$`, "i");
  /** An id with the former prefix (B-772 for RISA), any case; never when there is none. */
  const former = formerIdPrefix ? new RegExp(`^${formerIdPrefix}-(\\d+)$`, "i") : null;
  /** "12", "b-12" → "B-12"; a former id → this prefix's; anything else upper-cased. */
  const normalize = (s: string): string => {
    if (/^\d+$/.test(s)) return `${prefix}${s}`;
    const old = former?.exec(s);
    return old ? `${prefix}${old[1]}` : s.toUpperCase();
  };
  return {
    /** "B-" */
    prefix,
    pattern,
    /** The former prefix's "B-", or null. */
    formerPrefix: formerIdPrefix ? `${formerIdPrefix}-` : null,
    /** A pattern's source that also finds former ids, for a lookup in text (normalize what it finds). */
    lookupPattern: formerIdPrefix ? `(?:${idPrefix}|${formerIdPrefix})-\\d+` : pattern,
    /** Whether `s` is an id, in any case ("b-12" too), or a former one. */
    is: (s: string): boolean => whole.test(s) || !!former?.test(s),
    id: (n: number): string => `${prefix}${n}`,
    /** The id's number (a former id's too). */
    num: (id: string): number => Number(normalize(id).slice(prefix.length)),
    normalize,
  };
}

/**
 * The project's inbox store, or null when the config has no `inbox` group: the repo's
 * URL and the project's file there (`inbox.file`, else `<name>.md`).
 */
export function inboxStore(config: Config): { repo: string; file: string } | null {
  if (!config.inbox) return null;
  return { repo: config.inbox.repo, file: config.inbox.file ?? `${config.name}.md` };
}

/**
 * A config's store name: its inbox file's stem, else its name (the name `message` takes,
 * a lease's name and the hub keys a project's rows by). Here, so the asks store reads it
 * without the inbox store's modules.
 */
export const storeNameOf = (config: Config): string => {
  const s = inboxStore(config);
  return s ? s.file.replace(/\.md$/, "") : config.name;
};

/**
 * The project's planning store, or null without `inbox.planning`: the inbox store's
 * repo, the project's planning folder there (`folder`, named for the project's store
 * name: its inbox file's stem, as storeNameOf has it) and the backlog's
 * and archive's files in it. A topic's plan files are `<folder>/<topic>-prd.md`,
 * `-plan.md` and `-history.md` (loops/planning/plan-home.ts).
 */
export function planningStore(
  config: Config,
): { repo: string; folder: string; backlog: string; archive: string } | null {
  const s = inboxStore(config);
  if (!s || config.inbox.planning !== true) return null;
  const folder = s.file.replace(/\.md$/, "");
  return { repo: s.repo, folder, backlog: `${folder}/backlog.md`, archive: `${folder}/backlog-archive.md` };
}

/** The branch kinds, in the order a branch is matched against their prefixes. */
export const BRANCH_KINDS = ["prd", "slice", "plan", "hotfix"] as const;
type BranchKind = (typeof BRANCH_KINDS)[number];

/** This repo's branch kinds (or RISA_CONFIG's), once per file. */
const branchCache = new Map<string, ReturnType<typeof makeBranches>>();

/**
 * The branches' forms, from the config's trunk and prefixes: the one place in Node
 * that knows them (lib.sh's prd_prefix and the rest in bash). `prd/x`, `slice/x/2`,
 * `plan/x` and `hotfix/x` here; another project's prefixes give its own.
 * CONFIG: by default this repo's, read once.
 */
export function branchKinds(config?: Config): ReturnType<typeof makeBranches> {
  if (config) return makeBranches(config);
  const path = configPath();
  let made = branchCache.get(path);
  if (!made) branchCache.set(path, (made = makeBranches(loadConfig({ path }).config)));
  return made;
}

function makeBranches(config: Config) {
  const prefixes: Record<BranchKind, string> = config.branches.prefixes;
  const trunk: string = config.branches.trunk;
  /** The branch's kind by its prefix, else null. */
  const kindOf = (branch: string | null | undefined): BranchKind | null =>
    BRANCH_KINDS.find((k) => (branch ?? "").startsWith(prefixes[k])) ?? null;
  /** What follows the kind's prefix, or null when the branch isn't that kind. */
  const rest = (branch: string | null | undefined, kind: BranchKind): string | null =>
    (branch ?? "").startsWith(prefixes[kind]) ? (branch ?? "").slice(prefixes[kind].length) : null;
  /** A slice branch (<slice prefix><topic>/<n>) → { topic, n }, else null. */
  const sliceOf = (branch: string | null | undefined) => {
    const m = /^([^/]+)\/([^/]+)$/.exec(rest(branch, "slice") ?? "");
    return m ? { topic: m[1], n: m[2] } : null;
  };
  return {
    trunk,
    prefixes,
    kindOf,
    /** Whether the branch has the kind's prefix. */
    is: (branch: string | null | undefined, kind: BranchKind): boolean => rest(branch, kind) !== null,
    /** The branch of a kind: branch("prd", "x") → "prd/x"; branch("slice", "x", 2) → "slice/x/2". */
    branch: (kind: BranchKind, topic: string, n?: string | number): string =>
      `${prefixes[kind]}${topic}${n === undefined ? "" : `/${n}`}`,
    /** The name after a kind's prefix (prd/x, plan/x, hotfix/x → x), else null. */
    nameOf: rest,
    sliceOf,
    /** The topic of any kind's branch (its first part after the prefix), else "". */
    topicOf: (branch: string | null | undefined): string => {
      const kind = kindOf(branch);
      return kind ? ((rest(branch, kind) as string).split("/")[0] ?? "") : "";
    },
    /** lib.sh's parent_of: a slice → its PRD branch, anything else → the trunk. */
    parentOf: (branch: string): string => {
      const s = sliceOf(branch);
      return s ? `${prefixes.prd}${s.topic}` : trunk;
    },
    /** The trunk and the protected branches: never removed, never landed on by hand. */
    kept: [trunk, ...((config.branches.protected ?? []) as string[])],
  };
}

/**
 * What the tool's own commands are called in this repo (`tool.prd` and `tool.backlog`
 * in the config; `risa …` after the move): every prompt, hint and help line names them
 * through this or toolCmd (lib.sh's tool_command, prd_cmd and backlog_cmd in bash).
 * CONFIG: by default this repo's.
 */
export function toolCommands(config: Config = loadConfig().config): { prd: string; backlog: string } {
  return { prd: config.tool.prd, backlog: config.tool.backlog };
}

/** toolCommands per config file, read on first use. */
const toolCache = new Map<string, ReturnType<typeof toolCommands>>();
const toolNames = (): ReturnType<typeof toolCommands> => {
  const path = configPath();
  let names = toolCache.get(path);
  if (!names) toolCache.set(path, (names = toolCommands(loadConfig({ path }).config)));
  return names;
};

/**
 * This repo's tool command names, read when first asked for (never at import), so a
 * hint is `${toolCmd.prd} land`: the core's files never hold the literal names (the
 * boundary lint's tool-command rule).
 */
export const toolCmd = {
  get prd(): string {
    return toolNames().prd;
  },
  get backlog(): string {
    return toolNames().backlog;
  },
};

/**
 * The names other worktrees, the watchdog and GitHub share, built from the project's
 * name so they keep their values whatever the tool is called: an unsynced worktree,
 * the loaded launchd job and the commit statuses already posted still match. lib.sh,
 * commands/recover.sh and landing/unsynced.sh build the same from `config get name`.
 * CONFIG: by default this repo's.
 */
export function sharedNames(config: Config = loadConfig().config) {
  const name: string = config.name;
  return {
    /** the backlog command's lock, in the main checkout's git dir */
    backlogLock: `${name}-backlog.lock`,
    /** the commit a worktree's check passed on, in its git dir */
    checked: `${name}-checked`,
    /** a worktree's record of its last tooling run (tooling-record.ts), in its git dir */
    toolingRun: `${name}-tooling-run`,
    /** the inbox merge's scratch file, in the git dir */
    inboxMerged: `${name}-inbox-merged`,
    /** an unsynced landing's merge marker, in the worktree's git dir */
    unsyncedMerge: `${name}-unsynced-merge`,
    /** the watchdog's launchd job */
    launchdLabel: `com.${name}.prd-watchdog`,
    /** the dispatcher's launchd job or systemd unit (dispatch/dispatcher-service.ts) */
    dispatcherLabel: `com.${name}.dispatcher`,
    /** a service's launchd job or systemd unit (jobs/service-config.ts) */
    serviceLabel: (service: string): string => `com.${name}.service-${service}`,
    /** the commit status a CI verdict is posted under (`<context>/<tier>`) */
    ciContext: `${name}-ci`,
  };
}

/** Whether this file is the script Node was started on (through any symlink). */
const isMain = (): boolean => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path: not run as a command
    return false;
  }
};

if (isMain()) {
  const [verb, key] = process.argv.slice(2);
  const usage = (): never => {
    console.error("usage: config.ts get <key> | dump | check | where [dir]");
    exit(2);
  };
  if (verb === "where") {
    if (process.argv.length > 4) usage();
    let found: string | null;
    try {
      found = configIn(key ?? process.cwd());
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      console.error(e.message);
      exit(2);
    }
    if (!found) exit(1);
    console.log(found);
    exit(0);
  }
  if (!["get", "dump", "check"].includes(verb ?? "") || (verb === "get") !== (key !== undefined)) usage();
  let loaded: LoadedConfig;
  try {
    loaded = loadConfig();
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(e.message);
    exit(2);
  }
  if (verb === "dump") {
    console.log(dumpText(loaded));
  } else if (verb === "get") {
    const out = getOutput(loaded.config, key);
    process.stdout.write(out.stdout);
    process.stderr.write(out.stderr);
    if (out.code) exit(out.code);
  } else console.log(`config ok: ${loaded.path}`);
}
