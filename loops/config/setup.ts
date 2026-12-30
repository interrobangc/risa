// A project's setup: moving its config into the .risa folder, starting a new one, and
// checking the one the current directory's repo has. Each runs on a repo no config may
// load for yet, so bin/risa routes them here before prd.sh. None commits: each that
// writes prints the commit to make.
//
//   node setup.ts config migrate [--dry-run]
//       In the repo's main checkout: git mv risa.json to .risa/config.json and each of
//       RULE_FILES' data files a paths key names (when the file exists) to its default
//       name there, drop those keys (the loader finds them by name), turn a tooling
//       entry for a moved file into .risa, write the config (two-space indent, final
//       newline) and stage it. One line per move, then the commit. --dry-run: the same
//       lines, nothing changed. Exit 2 with one line, changing nothing: outside a repo,
//       no risa.json, the .risa folder there, a config that doesn't load, a moved file
//       dirty, untracked or git-ignored (checked before anything moves).
//   node setup.ts config check
//       Loads the config as `config.ts check` does from the current directory
//       (configPath: RISA_CONFIG, else the tool's own checkout's, or the current
//       directory's checkout's when the tool is a package or a release): prints
//       `config ok: <file>`, else each problem and exit 2. A .nvmrc at the config's
//       checkout root naming a Node major below NEEDED_NODE is a problem too.
//   node setup.ts init --name <slug> [--trunk <branch>] [--check <command>]
//                       [--prefix <kind>=<prefix>]...
//       Writes .risa/config.json (Risa's defaults for the rest: paths under plans/, the
//       id prefix from the name, no-op commands, a check hook running --check, the
//       branch prefixes each --prefix names (kinds prd, slice, plan, hotfix) over the
//       defaults prd/, slice/, plan/, hotfix/), the
//       folder's tier data and check plan rules (one tier, `check`, that every file asks
//       for), the backlog (its PRDs table, empty), the inbox and the archive; and, each
//       only when missing (never over a file there), the skeptic brief's docs: the
//       preferences doc and the planner's additions under docs/, plans/fixes-rules.md.
//       Makes sure the repo's .gitignore has IGNORED's lines (.loops/, the worktrees;
//       to-test/, land's reports), appending only the missing ones (creating the file
//       when absent) and printing one line naming them; a rerun adds nothing.
//       Prints a step for what it can't guess (a missing agents doc, a kept doc the
//       brief can't read, another .md beside the preferences doc), the machine config
//       line and the commit. Exit 2 with one line, writing nothing: outside a repo, a
//       config in either form there, another file it would write already there, a
//       value the loader refuses (a prefix among them); exit 2 with the usage line on an
//       unknown flag or --prefix kind, or a --prefix with no `=`.
//
// migratePlan, initFiles and withIgnores are the pure halves (no file system, no git), for tests.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONFIG_DIR,
  CONFIG_FILE,
  CONFIG_NAME,
  ConfigError,
  RULE_FILES,
  BRANCH_KINDS,
  configIn,
  configPath,
  configProblems,
  loadConfig,
} from "./config.ts";

/** The folder form's config, from the repo's root. */
const FOLDER_CONFIG = `${CONFIG_DIR}/${CONFIG_FILE}`;

/** The docs init writes only when missing, keeping one already there: the skeptic brief's. */
const PREFERENCES = "docs/preferences.md";
const PLANNER = "docs/planner.md";
const FIXES_RULES = "plans/fixes-rules.md";
const KEPT = new Set([PREFERENCES, PLANNER, FIXES_RULES]);

/**
 * The oldest Node major Risa runs on: package.json's `engines` (>=24), which cli.ts
 * refuses below. Spelled here, not imported from sessions/ (a context pair).
 */
const NEEDED_NODE = 24;

/**
 * A project's .nvmrc text (null: no file) against NEEDED_NODE: the problem line when it
 * names an older major, else null. An alias (`lts/*`, `node`, `stable`) can't be read
 * without nvm, so it is no problem here (RISA-2058).
 */
export function nvmrcProblem(text: string | null): string | null {
  const version = (text ?? "").trim().replace(/^v/, "");
  const major = /^(\d+)/.exec(version)?.[1];
  if (major === undefined || Number(major) >= NEEDED_NODE) return null;
  return `.nvmrc names Node ${version}; Risa needs Node ${NEEDED_NODE} or newer`;
}
// The never list's line as the skeptic brief reads it (review/door.ts readRules).
const NEVER_LINE =
  /\*\*Default on silence:\*\*.*Never \(`--waits`\):\s*.+?\s*\([^()]*\d{4}-\d{2}-\d{2}\)\s*$/m;

/** The lines a project's .gitignore needs: the loops' worktrees, land's reports (landing/land.sh). */
export const IGNORED = [".loops/", "to-test/"];

/** A refusal: one line, exit 2, nothing changed. */
class Refusal extends Error {}

/** @param raw */
const json = (raw: Record<string, any>) => `${JSON.stringify(raw, null, 2)}\n`;

/** TEXT as one sh word, single-quoted. */
const shQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** A RULE_FILES file's path in the folder, by its key. */
const ruleFile = (key: string) => `${CONFIG_DIR}/${RULE_FILES.find(([k]) => k === key)?.[1]}`;

/**
 * What migrate does to a risa.json repo: the moves (from → to, from the root) and the
 * new config's text. A key naming a missing file stays, unmoved.

 * @param opts EXISTS: whether a path from the root is there (default: the file system)
 */
export function migratePlan({
  root,
  raw,
  exists = (rel) => existsSync(join(root, rel)),
}: {
  root: string;
  raw: Record<string, any>;
  exists?: (rel: string) => boolean;
}): { moves: [string, string][]; dropped: string[]; text: string } {
  const moves: [string, string][] = [[CONFIG_NAME, FOLDER_CONFIG]];
  const paths = { ...raw.paths };
  const dropped: string[] = [];
  for (const [key, name] of RULE_FILES) {
    const from = paths[key];
    if (typeof from !== "string" || !exists(from)) continue;
    moves.push([from, `${CONFIG_DIR}/${name}`]);
    delete paths[key];
    dropped.push(`paths.${key}`);
  }
  const moved = new Set(moves.map(([from]) => from));
  if (Array.isArray(paths.tooling))
    paths.tooling = [...new Set(paths.tooling.map((p: string) => (moved.has(p) ? CONFIG_DIR : p)))];
  return { moves, dropped, text: json({ ...raw, paths }) };
}

/**
 * The files init writes (path from the root → text): the folder's config, its tier data
 * and check plan rules (by RULE_FILES' names, so the loader finds them), and the backlog,
 * inbox and archive under plans/; and the skeptic brief's docs (init keeps any already
 * there): the preferences doc with its never list (dated DATE), the planner's additions
 * (_What to ask_) and the fixes rules. The check hook runs CHECK through sh, which drops
 * the mode, base and test files check-hook.sh appends. PREFIXES (kind → prefix) go over
 * the default branch prefixes.

 */
export function initFiles({
  name,
  trunk = "main",
  check = "true",
  prefixes = {},
  date = new Date().toISOString().slice(0, 10),
}: {
  name: string;
  trunk?: string;
  check?: string;
  prefixes?: Record<string, string>;
  date?: string;
}): Record<string, string> {
  const idPrefix = String(name)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  const config = {
    name,
    tool: { prd: "risa", backlog: "risa backlog" },
    paths: {
      backlog: "plans/backlog.md",
      inbox: "plans/inbox.md",
      archive: "plans/backlog-archive.md",
      plans: "plans",
      docs: "docs",
      agentsDoc: "AGENTS.md",
      preferences: PREFERENCES,
      tooling: [CONFIG_DIR],
    },
    roles: { planner: { additions: PLANNER } },
    branches: {
      trunk,
      prefixes: { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/", ...prefixes },
    },
    backlog: { prdsHeading: "## PRDs", idPrefix },
    commands: {
      install: "true",
      check,
      typecheck: "true",
      typegen: "true",
      datastoreStart: "true",
      datastoreReset: "true",
      datastoreSeed: "true",
    },
    hooks: { check: `sh -c ${shQuote(check)} check` },
  };
  // One tier, `check`: CI's one job runs the project's check, on `ci/<tier>/<branch>` refs.
  const tiers = {
    tiers: ["check"],
    jobs: { check: ["check"] },
    fileGroups: [{ group: "check", pattern: "*", tier: "check" }],
    narrowedTiers: ["check"],
    browserCheck: "browser-checks/*.spec.js",
    narrowedFile: ".risa-narrowed.json",
    forcedFlakeFile: ".risa-force-flake.json",
    refPrefix: "ci/",
  };
  // Every file no rule covers asks for the suite's tier: here, the one tier.
  const checkPlan = {
    ownTests: "\\.(integration|component)\\.test\\.[^/]+$",
    suite: { tier: "check", rules: [] },
  };
  const summary = [
    "## Summary",
    "",
    "<!-- Generated by `risa backlog` on every write: don't edit this table by hand. -->",
    "",
    "| Id | Type | Status | PRD | Owner | Title |",
    "| -- | ---- | ------ | --- | ----- | ----- |",
  ];
  const backlog = [
    "# Backlog",
    "",
    "Agents keep this file through `risa backlog`; you review it. Add new things in [inbox.md](inbox.md).",
    "",
    "## PRDs",
    "",
    "The PRD registry: row order is the priority. Edit it only with `risa backlog prd`.",
    "",
    "| PRD | Flags | After | Hot files | Doc and notes |",
    "| --- | ----- | ----- | --------- | ------------- |",
    "",
    ...summary,
    "",
    "## Items",
    "",
  ];
  const inbox = [
    "# Inbox",
    "",
    "Add anything here: one line per item, under the heading that fits. Agents file each line into the backlog ([backlog.md](backlog.md)) and add its id.",
    "",
    "## Bugs",
    "",
    "## Features",
    "",
  ];
  const archive = [
    "# Backlog archive",
    "",
    "Finished items, moved here from [backlog.md](backlog.md) by `risa backlog archive`. Don't edit it by hand.",
    "",
    "## Items",
    "",
  ];
  const preferences = [
    "# Preferences",
    "",
    "What the user has decided about how work runs here. A skeptic briefs from the never list below: keep its line's shape (the list, then a dated note in parentheses).",
    "",
    `- **Default on silence:** a recommended question takes its recommendation after 30 minutes unless answered (\`--defaults\`). Never (\`--waits\`): money, data loss or a change to existing data, a live deploy, a destructive step, a new dependency; and when unsure. (risa init, ${date})`,
    // What carries the order, on a line of its own: the one above has to end in its date (NEVER_LINE).
    "  - [code: risa:loops/review/review-rules.ts]",
    "",
  ];
  const planner = [
    "## What to ask",
    "",
    "Ask only when a wrong guess is costly to undo or the choice is the user's alone, and neither the items nor the [preferences](preferences.md) answer it: scope, existing data, a new dependency or paid service. Never ask about naming, layout or test choices: take the smallest version that fits, and record it as assumed.",
    "",
    "**Unattended** runs take each recommendation; a question on the never list waits for the user.",
    "",
  ];
  const fixesRules = [
    "# Fixes rules",
    "",
    "- **One slice and one backlog item per fix.** A big fix is split into slices that each land on their own.",
    "- **A fix gets a test** beside the code it changes, naming it in the slice's acceptance criteria.",
    "",
  ];
  return {
    [FOLDER_CONFIG]: json(config),
    [ruleFile("tierData")]: json(tiers),
    [ruleFile("checkPlanRules")]: json(checkPlan),
    [config.paths.backlog]: backlog.join("\n"),
    [config.paths.inbox]: inbox.join("\n"),
    [config.paths.archive]: archive.join("\n"),
    [PREFERENCES]: preferences.join("\n"),
    [PLANNER]: planner.join("\n"),
    [FIXES_RULES]: fixesRules.join("\n"),
  };
}

/**
 * TEXT (a .gitignore's, null when there's none) with IGNORED's missing lines appended,
 * every other line as it was. A line matches with or without its leading or trailing
 * slash.

 */
export function withIgnores(text: string | null): { text: string; added: string[] } {
  const have = new Set((text ?? "").split("\n").map((l: string) => l.trim().replace(/^\/|\/$/g, "")));
  const added = IGNORED.filter((line) => !have.has(line.replace(/\/$/, "")));
  if (!added.length) return { text: text ?? "", added };
  const head = text && !text.endsWith("\n") ? `${text}\n` : (text ?? "");
  return { text: `${head}${added.join("\n")}\n`, added };
}

/**
 * Makes ROOT's .gitignore have IGNORED's lines. Returns the line to print, or none.

 */
export function ensureIgnores(root: string): string[] {
  const file = join(root, ".gitignore");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const { text, added } = withIgnores(before);
  if (!added.length) return [];
  writeFileSync(file, text);
  return [`${before === null ? "wrote" : "added to"} .gitignore: ${added.join(" ")}`];
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The repo's root and main checkout, or a Refusal outside one. */
function repoOf(cwd: string) {
  try {
    const root = git(cwd, "rev-parse", "--show-toplevel");
    const main =
      git(cwd, "worktree", "list", "--porcelain")
        .split("\n")[0]
        ?.replace(/^worktree /, "") ?? root;
    return { root, main };
  } catch {
    throw new Refusal(`${cwd}: not in a git repo`);
  }
}

/** The loader's problems as one line, or a Refusal naming them. */
function mustLoad(file: string, raw: unknown) {
  const problems = configProblems(raw);
  if (problems.length) throw new Refusal(problems.map((p) => `${file}: ${p}`).join("; "));
}

/**
 * The FROMS git doesn't track (an ignored one marked so), which git mv would fail on:
 * git status shows nothing for an ignored file, or for an untracked one under
 * status.showUntrackedFiles=no.

 */
function untrackedOf(root: string, froms: string[]): string[] {
  return froms
    .filter((from) => {
      try {
        git(root, "--literal-pathspecs", "ls-files", "--error-unmatch", "--", from);
        return false;
      } catch {
        // fallback: git doesn't track it, the answer asked for
        return true;
      }
    })
    .map((from) => {
      try {
        git(root, "check-ignore", "-q", "--no-index", "--", from);
        return `${from} (ignored)`;
      } catch {
        return from;
      }
    });
}

/**
 * `config migrate`, in CWD's repo. Returns the lines to print.

 */
export function migrate({
  cwd = process.cwd(),
  dryRun = false,
}: { cwd?: string; dryRun?: boolean } = {}): string[] {
  const { root } = repoOf(cwd);
  if (existsSync(join(root, CONFIG_DIR)))
    throw new Refusal(`${CONFIG_DIR}/ is already there: nothing to migrate`);
  const file = join(root, CONFIG_NAME);
  if (!existsSync(file)) throw new Refusal(`no ${CONFIG_NAME} at ${root}`);
  let raw: Record<string, any>;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Refusal(`${CONFIG_NAME}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  mustLoad(CONFIG_NAME, raw);
  const plan = migratePlan({ root, raw });
  const froms = plan.moves.map(([from]) => from);
  const untracked = untrackedOf(root, froms);
  if (untracked.length)
    throw new Refusal(
      `${untracked.join(", ")}: not tracked by git, so git mv can't move it; track it (git add -f, then commit) or move it by hand`,
    );
  // -z: NUL-ended `XY name` entries; untrimmed, so a leading space of XY stays.
  const dirty = execFileSync("git", ["-C", root, "status", "--porcelain", "-z", "--", ...froms], {
    encoding: "utf8",
  });
  if (dirty) {
    const names = dirty
      .split("\0")
      .filter(Boolean)
      .map((l: string) => l.slice(3));
    throw new Refusal(`${names.join(", ")}: uncommitted or untracked; commit them first`);
  }
  const lines = plan.moves.map(([from, to]) => `${dryRun ? "would move" : "moved"} ${from} → ${to}`);
  lines.push(
    ...plan.dropped.map((key) => `${dryRun ? "would drop" : "dropped"} ${key} (found by its name now)`),
  );
  if (dryRun) return [...lines, "nothing changed (--dry-run)"];
  mkdirSync(join(root, CONFIG_DIR), { recursive: true });
  for (const [from, to] of plan.moves) git(root, "mv", from, to);
  writeFileSync(join(root, FOLDER_CONFIG), plan.text);
  git(root, "add", FOLDER_CONFIG);
  return [...lines, `staged; commit it: git commit -m "chore: move the risa config into ${CONFIG_DIR}/"`];
}

/**
 * The steps a kept doc (THERE: the kept docs) needs before the project-data check passes,
 * and one for each other .md beside the preferences doc, which no role names.

 */
function keptDocSteps(root: string, there: string[]): string[] {
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  const steps: string[] = [];
  if (there.includes(PREFERENCES) && !NEVER_LINE.test(read(PREFERENCES)))
    steps.push(
      `${PREFERENCES} (paths.preferences) has no never list for the skeptic brief: add a line "- **Default on silence:** … Never (\`--waits\`): <the list> (<note>, YYYY-MM-DD)"`,
    );
  if (there.includes(PLANNER) && !/^## What to ask\s*$/m.test(read(PLANNER)))
    steps.push(
      `${PLANNER} (roles.planner.additions) has no "## What to ask" section for the skeptic brief: add one`,
    );
  const folder = dirname(PREFERENCES);
  const others = readdirSync(join(root, folder))
    .filter((f: string) => f.endsWith(".md"))
    .map((f: string) => `${folder}/${f}`)
    .filter((rel: string) => rel !== PREFERENCES && rel !== PLANNER);
  if (others.length)
    steps.push(
      `${others.join(", ")}: no role names it, and every .md beside ${PREFERENCES} must be one's: name it in the config (roles.<role>.additions or replacement), or move it out of ${folder}/`,
    );
  return steps;
}

/**
 * `init`, in CWD's repo. Returns the lines to print.

 */
export function init({
  cwd = process.cwd(),
  name,
  trunk,
  check,
  prefixes,
}: {
  cwd?: string;
  name?: string;
  trunk?: string;
  check?: string;
  prefixes?: Record<string, string>;
}): string[] {
  if (name === undefined) throw new Refusal("--name <slug> is required");
  const { root, main } = repoOf(cwd);
  let found: string | null | undefined;
  try {
    found = configIn(root);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    throw new Refusal(e.message);
  }
  if (found) throw new Refusal(`${found}: a project config is already there`);
  const files = initFiles({ name, trunk, check, prefixes });
  mustLoad(FOLDER_CONFIG, JSON.parse(files[FOLDER_CONFIG] ?? "{}"));
  const there = Object.keys(files).filter((rel) => existsSync(join(root, rel)));
  const refused = there.filter((rel) => !KEPT.has(rel));
  if (refused.length) throw new Refusal(`${refused.join(", ")}: already there; init writes only new files`);
  for (const [rel, text] of Object.entries(files)) {
    if (there.includes(rel)) continue;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  const ignored = ensureIgnores(root);
  const config = JSON.parse(files[FOLDER_CONFIG] ?? "{}");
  const missing = [config.paths.agentsDoc, config.paths.docs].filter((rel) => !existsSync(join(root, rel)));
  return [
    ...Object.keys(files).map((rel) =>
      there.includes(rel) ? `kept ${rel} (already there)` : `wrote ${rel}`,
    ),
    ...ignored,
    ...keptDocSteps(root, there),
    ...(missing.length
      ? [
          `the config names ${missing.join(" and ")} (paths.agentsDoc, paths.docs): add them, or change those paths`,
        ]
      : []),
    `add this repo to ~/.risa/machine.json's repos: ${JSON.stringify({ path: main, work: true })}`,
    `then commit: git add ${[...new Set(Object.keys(files).map((rel) => rel.split("/")[0])), ...(ignored.length ? [".gitignore"] : [])].join(" ")} && git commit -m "chore: start risa"`,
  ];
}

const USAGE =
  "usage: risa config migrate [--dry-run] | risa config check | risa init --name <slug> [--trunk <branch>] [--check <command>] [--prefix prd|slice|plan|hotfix=<prefix>]...";

/**
 * `config check`: the config configPath finds from CWD (ENV; TOOL_ROOT: the tool's own
 * folder, tests pass one), loaded.
 */
function configCheck(
  cwd: string,
  { env = process.env, toolRoot }: { env?: Record<string, string | undefined>; toolRoot?: string },
): { out: string[]; err: string[]; code: number } {
  try {
    const { path, root } = loadConfig({ path: configPath(env, cwd, toolRoot) });
    // The .nvmrc use_node and startEnv put first on PATH, from the config's checkout.
    const nvmrc = join(root, ".nvmrc");
    const problem = nvmrcProblem(existsSync(nvmrc) ? readFileSync(nvmrc, "utf8") : null);
    if (problem) return { out: [], err: [`${nvmrc}: ${problem}`], code: 2 };
    return { out: [`config ok: ${path}`], err: [], code: 0 };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { out: [], err: e.problems, code: 2 };
  }
}

/**
 * The CLI: the lines to print and the exit code.
 * @param opts for `config check` (default: the process env, the tool's own folder)
 */
export function cli(
  argv: string[],
  cwd: string = process.cwd(),
  opts: { env?: Record<string, string | undefined>; toolRoot?: string } = {},
): { out: string[]; err: string[]; code: number } {
  const [verb, ...rest] = argv;
  const who = verb === "config" ? "risa config migrate" : "risa init";
  try {
    if (verb === "config" && rest[0] === "migrate" && rest.slice(1).every((a) => a === "--dry-run"))
      return { out: migrate({ cwd, dryRun: rest.includes("--dry-run") }), err: [], code: 0 };
    if (verb === "config" && rest[0] === "check" && rest.length === 1) return configCheck(cwd, opts);
    if (verb === "init") {
      const flags: Record<string, string> = {};
      const prefixes: Record<string, string> = {};
      for (let i = 0; i < rest.length; i += 2) {
        const flag = rest[i] ?? "";
        const value = rest[i + 1];
        if (!["--name", "--trunk", "--check", "--prefix"].includes(flag) || value === undefined)
          return { out: [], err: [USAGE], code: 2 };
        if (flag === "--prefix") {
          const at = value.indexOf("=");
          const kind = value.slice(0, at);
          if (at < 0 || !(BRANCH_KINDS as readonly string[]).includes(kind))
            return { out: [], err: [USAGE], code: 2 };
          prefixes[kind] = value.slice(at + 1);
        } else flags[flag.slice(2)] = value;
      }
      return { out: init({ cwd, ...flags, prefixes }), err: [], code: 0 };
    }
    return { out: [], err: [USAGE], code: 2 };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return { out: [], err: [`${who}: ${e.message}`], code: 2 };
  }
}

/** Whether this file is the script Node was started on (through any symlink). */
const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

if (isMain()) {
  const { out, err, code } = cli(process.argv.slice(2));
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
  process.exit(code);
}
