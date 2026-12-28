// The loops/ modules a test's temp repo needs, found, not listed (RISA-1472), as
// test-backlog-files.mjs finds backlog/'s. The dispatcher fixtures once copied loops/
// files by hand, each its own list, so a new import in dispatch.mjs (or anything it
// imports) broke them with ERR_MODULE_NOT_FOUND (fixes-bug-later slice 24: 10
// dispatch-restart tests; agent-roles-tender slice 1: 224 tests in 26 files).
//
// - loopsFiles(opts): the loops/ files (paths from loops/, sorted) reachable from opts.roots (paths
//   from the repo root) through relative imports, the same walk as backlogFiles
//   (reachable), plus opts.extra: the files no import reaches that a fixture names
//   itself (shell scripts, JSON, a module a command spawns). A file
//   in a subfolder keeps its path (dispatch/state.ts); one under node_modules never counts.
//   A shell script in the set is followed too (RISA-2875): a module it runs or a script it
//   sources by a loops/ path (`node "$(dirname "$0")/../build/redo-log.ts"`,
//   `source "$loops_lib_dir/shared/lib.sh"`) joins, and that module's imports follow, so a new
//   module commands/new.sh spawns no longer breaks the fixtures that copy commands/new.sh (commands/stack.test.mjs:
//   17 tests). A name in a comment, or one built from a variable alone, never counts.
//   opts.shell false skips this, for a fixture that keeps a script's modules out on
//   purpose (commands/ls.test.mjs: the Node status parts print nothing when missing).
//   A module a reached module spawns by a literal path (`new URL("./hub-ops.ts",
//   import.meta.url)`) joins too, and its imports follow (RISA-1817: store/hub.ts's hubCall
//   spawns store/hub-ops.ts, which a fixture tick needs on every hub call, though no
//   import of the dispatcher's may name it); a script named so is followed as above. A
//   path built from a variable, or one in a comment, never counts.
// - loopsCopyFilter(name): the one rule for a fixture that copies loops/ by listing it:
//   a non-test module (JavaScript or TypeScript) or a shell script, never a test or a
//   declaration file, so a .ts module a command needs is never dropped.
// - copyLoopsFolders(dest, root): for the flat copies that list loops/ with loopsCopyFilter: the
//   code subfolders (dispatch/), each a folder with a module loopsCopyFilter takes that is
//   a TypeScript module that is not a -fixture file (codeHash's rule, dispatch/code-stamp.ts), and
//   shared/, copied beside them into DEST (the loops folder the site copies into). A
//   -fixture.ts in a folder that qualifies is still copied: fixtures may import it.
// - Any of these copies takes the Markdown a copied module reads by a literal path too
//   (`new URL("./words.md", import.meta.url)`: the texts code fills); one that takes
//   config/host.ts takes the loops/*-settings.json files it reads too, and one that takes
//   config/settings.ts or config/names.ts each area's settings.json or names.json, and one that takes
//   testing/lease-kinds.ts or lease.sh the lease-kinds.json it names; and one that takes
//   lease.sh the module of the commands named in that file, which lease.sh's Node runs.
// - copyLoops(repo, opts): copies them into REPO/loops/ (each folder made if missing), and the
//   ci/ modules the same imports reach into REPO/ci/ (RISA-2873), and the backlog/ ones into
//   REPO/backlog/ (RISA-3767), each of these only where REPO has no file of that path, so a
//   backlog/ stub a fixture wrote first stays, as copyBacklog leaves a loops/ one. A fixture
//   that stubs a loops/ file (sessions/open-session.sh) writes its stub after.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { ROOT, reachable, sayModules, underDir } from "./test-backlog-files.mjs";

/**
 * The dispatcher's entry points: dispatch.mjs, commands/ask-front.ts, commands/job-lost.ts, commands/lander-front.ts and jobs/job.ts (which it spawns),
 * commands/signal.ts and report.ts (which a lost job and a stand-down start), commands/bye-front.ts (which its
 * fixtures run) and sessions/open-session.ts (which a wake runs by its path, dispatch/wake.ts).
 */
export const DISPATCH_ROOTS = [
  "loops/dispatch.mjs",
  "loops/commands/ask-front.ts",
  "loops/commands/lander-front.ts",
  "loops/jobs/job.ts",
  "loops/commands/job-lost.ts",
  "loops/commands/report.ts",
  "loops/commands/signal.ts",
  "loops/commands/bye-front.ts",
  "loops/sessions/open-session.ts",
];

/**
 * session.sh's entry points: the modules it runs (their imports follow) as roots, and
 * its shell and settings files as extra, for a fixture that starts a session through it.
 */
export const SESSION_SH = {
  roots: [
    "sessions/sessions.ts",
    "sessions/session-names.ts",
    "sessions/captain.ts",
    "config/host.ts",
    "config/machine.ts",
    "config/config.ts",
    "review/skeptic-agents.ts",
  ].map((f) => `loops/${f}`),
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};

/**
 * Whether a fixture copying loops/ by listing it keeps NAME: a non-test module
 * (JavaScript or TypeScript) or a shell script; never a test or a declaration file.
 * @param {string} name
 * @returns {boolean}
 */
export function loopsCopyFilter(name) {
  if (name.includes(".test.") || name.endsWith(".d.ts")) return false;
  return /\.(mjs|js|ts|sh)$/.test(name);
}

/**
 * The loops/ files (paths from loops/, sorted, a subfolder's kept) reachable from
 * opts.roots, with opts.extra and
 * what the shell scripts among them run or source (unless opts.shell is false).
 * @param {{ roots?: string[], extra?: string[], root?: string, shell?: boolean }} [opts]
 * @returns {string[]}
 */
export function loopsFiles(opts = {}) {
  return reach(opts).loops;
}

/**
 * loopsFiles' walk: the loops/ files it lists, and the ci/ and backlog/ files (paths from
 * each, sorted) the same imports reach, which copyLoops copies too (RISA-2873, RISA-3767).
 * @param {{ roots?: string[], extra?: string[], root?: string, shell?: boolean }} opts
 */
function reach({ roots = DISPATCH_ROOTS, extra = [], root = ROOT, shell: follow = true }) {
  const loops = join(root, "loops");
  /** The shell scripts (and extra), paths from loops/; the walk's roots, paths from ROOT. */
  const scripts = [...extra];
  const starts = new Set(roots);
  let reached = new Set();
  let shell = /** @type {string[]} */ ([]);
  // To a fixed point: a script's modules and a module's spawned files each add to the walk.
  for (let grew = true; grew;) {
    grew = false;
    shell = follow ? shellReach(scripts, root) : [];
    for (const f of shell) if (!f.endsWith(".sh")) starts.add(`loops/${f}`);
    if ([...scripts, ...shell].includes("lease.sh") && existsSync(join(loops, KINDS_COMMANDS)))
      starts.add(`loops/${KINDS_COMMANDS}`);
    reached = reachable([...starts], root);
    for (const f of spawnedBy(reached, root)) {
      const script = relative(loops, f);
      if (!f.endsWith(".sh") && !reached.has(f)) {
        starts.add(relative(root, f));
        grew = true;
      } else if (f.endsWith(".sh") && !script.startsWith("..") && !scripts.includes(script)) {
        scripts.push(script);
        grew = true;
      }
    }
  }
  const files = [...underDir(reached, loops), ...scripts, ...shell];
  if (files.includes(POSTS)) files.push(...settingsFiles(join(root, "loops")));
  if (files.includes("config/settings.ts")) files.push(...areaSettings(join(root, "loops")));
  if (files.includes(KINDS) || files.includes("lease.sh")) files.push(KINDS_DATA);
  return {
    loops: [...new Set(files)].sort(),
    ci: underDir(reached, join(root, "ci")),
    backlog: underDir(reached, join(root, "backlog")),
  };
}

/** A literal sibling path a module resolves against its own URL: `new URL("./x.mjs", import.meta.url)`. */
const SPAWN_PATH = /new URL\(\s*(["'])(\.{1,2}\/[^"'\s$]+\.(?:mjs|ts|sh|md))\1\s*,\s*import\.meta\.url\s*\)/g;

/**
 * The files (absolute paths, under ROOT) the modules in REACHED name by a literal SPAWN_PATH
 * on a non-comment line, when the file is there: the modules they spawn or read as code, and the Markdown they read words from.
 * @param {Iterable<string>} reached
 * @param {string} root
 * @returns {string[]}
 */
function spawnedBy(reached, root) {
  const out = new Set();
  for (const file of reached) {
    if (!/\.(mjs|ts)$/.test(file)) continue;
    const code = readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    for (const [, , spec] of code.matchAll(SPAWN_PATH)) {
      const next = resolve(dirname(file), /** @type {string} */ (spec));
      if (next.startsWith(root + sep) && existsSync(next)) out.add(next);
    }
  }
  return [...out];
}

// A launch hands its program the session settings files, and takes its recorder's command from
// context-settings.json (offload-last-hop-4), which no import names.
const POSTS = "sessions/posts.ts";

/** The data files each area declares, which config/settings.ts and config/names.ts read by listing the folders. */
const AREA_DATA = ["settings.json", "names.json"];

/** The settings.json of each folder of LOOPS that has one (paths from it). */
function areaSettings(/** @type {string} */ loops) {
  return readdirSync(loops)
    .map((d) => `${d}/settings.json`)
    .filter((f) => existsSync(join(loops, f)));
}

/** The session settings files at LOOPS' top (`*-settings.json`, names), none where there are none. */
function settingsFiles(/** @type {string} */ loops) {
  return readdirSync(loops).filter((f) => f.endsWith("-settings.json"));
}
/** The kinds of lease, a data file: this module and lease.sh name it by its path alone. */
const KINDS = "testing/lease-kinds.ts";
const KINDS_DATA = "testing/lease-kinds.json";
const KINDS_COMMANDS = "testing/lease-results.ts";

/** A loops/ path a shell line names after a `$var/`, `${var}/` or `$(dirname …)/` prefix. */
const SHELL_PATH = /\$(?:\{?\w+\}?|\(dirname "\$(?:0|\{BASH_SOURCE\[0\]\})"\))\/([\w./-]+\.(?:mjs|ts|sh))\b/g;

/**
 * The loops/ files (paths from loops/) the shell scripts among EXTRA run or source, and
 * theirs in turn: each path a non-comment line names after a variable prefix, taken from
 * loops/ or else the script's own folder, when the file is there.
 * @param {string[]} extra
 * @param {string} root
 * @returns {string[]}
 */
function shellReach(extra, root) {
  const loops = join(root, "loops");
  const seen = new Set();
  const todo = extra.filter((f) => f.endsWith(".sh"));
  while (todo.length) {
    const script = /** @type {string} */ (todo.pop());
    const file = join(loops, script);
    if (!existsSync(file)) continue;
    const code = readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    for (const [, name] of code.matchAll(SHELL_PATH)) {
      const hit = [name, join(dirname(script), name)].find(
        (f) => !f.startsWith("..") && existsSync(join(loops, f)),
      );
      if (!hit || seen.has(hit) || extra.includes(hit)) continue;
      seen.add(hit);
      if (hit.endsWith(".sh")) todo.push(hit);
    }
  }
  return [...seen];
}

/**
 * Copies loopsFiles(opts) into REPO/loops/, and the ci/ modules the same imports reach into
 * REPO/ci/ (RISA-2873: a loops/ module's new import of a ci/ module broke the fixtures), and
 * the backlog/ ones REPO lacks into REPO/backlog/ (RISA-3767).
 * @param {string} repo
 * @param {{ roots?: string[], extra?: string[], root?: string, shell?: boolean }} [opts]
 * @returns {string[]} the paths (from loops/) copied into loops/
 */
export function copyLoops(repo, opts = {}) {
  const root = opts.root ?? ROOT;
  mkdirSync(join(repo, "loops"), { recursive: true });
  const { loops, ci, backlog } = reach(opts);
  for (const [dir, files] of /** @type {const} */ ([
    ["loops", loops],
    ["ci", ci],
    ["backlog", backlog.filter((f) => !existsSync(join(repo, "backlog", f)))],
  ]))
    for (const f of files) {
      mkdirSync(dirname(join(repo, dir, f)), { recursive: true });
      copyFileSync(join(root, dir, f), join(repo, dir, f));
    }
  sayModules(repo);
  return loops;
}

/**
 * Copies the code subfolders of ROOT/loops (a folder, never node_modules, holding at least
 * one TypeScript file loopsCopyFilter takes that is not a -fixture file, or shared/) into DEST/<folder>, each file loopsCopyFilter
 * takes. The flat copies call it beside what they copy; with no such folder it does nothing.
 * @param {string} dest the loops folder the site copies into
 * @param {string} [root]
 * @returns {string[]} the folder names copied
 */
export function copyLoopsFolders(dest, root = ROOT) {
  const from = join(root, "loops");
  const done = [];
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === "node_modules") continue;
    const files = readdirSync(join(from, e.name), { withFileTypes: true })
      .filter((f) => f.isFile() && loopsCopyFilter(f.name))
      .map((f) => f.name);
    if (e.name !== "shared" && !files.some((f) => f.endsWith(".ts") && !/-fixture\.ts$/.test(f))) continue;
    for (const name of AREA_DATA) if (existsSync(join(from, e.name, name))) files.push(name);
    if (files.some((f) => `${e.name}/${f}` === KINDS)) files.push(basename(KINDS_DATA));
    const deeper = readdirSync(join(from, e.name), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => readdirSync(join(from, e.name, d.name)).map((f) => join(d.name, f)))
      .filter((f) => f.endsWith(".ts"));
    const words = spawnedBy(
      [...files, ...deeper].map((f) => join(from, e.name, f)),
      root,
    ).filter((f) => f.endsWith(".md") && f.startsWith(from + sep));
    for (const f of words) {
      mkdirSync(dirname(join(dest, relative(from, f))), { recursive: true });
      copyFileSync(f, join(dest, relative(from, f)));
    }
    for (const f of files) {
      mkdirSync(dirname(join(dest, e.name, f)), { recursive: true });
      copyFileSync(join(from, e.name, f), join(dest, e.name, f));
    }
    // A context's own folders of TypeScript (providers/adapters/) go with it.
    for (const deep of readdirSync(join(from, e.name), { withFileTypes: true }))
      if (deep.isDirectory())
        for (const f of readdirSync(join(from, e.name, deep.name)).filter(
          (n) => n.endsWith(".ts") && loopsCopyFilter(n),
        )) {
          mkdirSync(join(dest, e.name, deep.name), { recursive: true });
          copyFileSync(join(from, e.name, deep.name, f), join(dest, e.name, deep.name, f));
        }
    if (files.some((f) => `${e.name}/${f}` === POSTS))
      for (const f of settingsFiles(from)) copyFileSync(join(from, f), join(dest, f));
    done.push(e.name);
  }
  sayModules(dest, ["."]);
  return done;
}
