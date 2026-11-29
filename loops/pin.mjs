// The project's pinned Risa against the release running (RISA-1050): the config's
// `risaVersion` (config.mjs, through its loader) is the pin, and the running version
// is the tag of the release folder this code runs from (~/.risa/releases/<tag>, as
// dispatch.mjs's followsLink reads one). Both known and different: one warning
// line, which `risa status` (ls.sh) prints and the dispatcher logs at its start and
// after each re-exec. A warning only: nothing is refused (that is RISA-1017's).
// No pin, or a run from a checkout rather than a release: nothing.
//
// The pin picks the release (RISA-1017, pinTarget): run from a release in a project
// pinning another, bin/risa execs the pinned one (~/.risa/releases/v<pin>), or
// refuses with the line that installs it; `ask` and `asks` pass a missing pin.
//
//   node pin.mjs [--root <tool folder>]   prints the line, or nothing (exit 0 either way)
//   node pin.mjs target [<command>]       for bin/risa: the pinned release's folder to
//                                         run, nothing, or the refusal on stderr (exit 2)
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutRoot, configPath, loadConfig } from "./config.mjs";
import { configFor, mainOf } from "./machine.mjs";

/** A version without its `v` prefix (v0.2.0 and 0.2.0 are one version). @param {string} v */
const bare = (v) => String(v).trim().replace(/^v/, "");

/**
 * The warning when PIN (the config's risaVersion) and RUNNING (the release's tag)
 * are both known and differ, else null. Pure.
 * @param {string | null | undefined} pin @param {string | null | undefined} running
 */
export function pinWarning(pin, running) {
  if (!pin || !running || bare(pin) === bare(running)) return null;
  return `risa version: this project pins v${bare(pin)} (risaVersion) but release v${bare(running)} is running`;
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
 * The release ROOT runs as: its folder's tag when ROOT is a folder of
 * HOME/.risa/releases (its package.json version when the name isn't one), else null
 * (a checkout, the main one included).
 * @param {string} root @param {string} [home]
 */
export function runningRelease(root, home = homedir()) {
  const r = real(root);
  if (dirname(r) !== real(join(home, ".risa", "releases"))) return null;
  const tag = basename(r);
  if (/^v?\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(tag)) return tag;
  try {
    return String(JSON.parse(readFileSync(join(r, "package.json"), "utf8")).version || "") || null;
  } catch {
    return null;
  }
}

/**
 * The warning for the tool at ROOT on the config ENV finds (loadConfig), or null; a
 * config that doesn't load has no pin to compare.
 * @param {string} root @param {NodeJS.ProcessEnv} [env]
 */
export function pinWarningAt(root, env = process.env) {
  let pin;
  try {
    pin = loadConfig({ env }).config.risaVersion ?? null;
  } catch {
    return null;
  }
  return pinWarning(pin, runningRelease(root, env.HOME || homedir()));
}

/** The asks queue's commands: a missing pin never refuses them (ship's notify files that way). */
const PASS_MISSING = new Set(["ask", "asks"]);

/**
 * The config this run's pin comes from: RISA_CONFIG when it is a pin (one equal to
 * RISA_CONFIG_FOUND is an inherited found mark, as lib.sh's find_repo reads it, and
 * counts as unset), else CWD's checkout's config, else its main checkout's (RISA-1161:
 * configFor, as `machine.mjs repo` reads a worktree with none of its own), else null
 * (outside a checkout).
 * @param {Record<string, string | undefined>} env @param {string} cwd
 */
function pinnedConfig(env, cwd) {
  if (env.RISA_CONFIG && env.RISA_CONFIG !== env.RISA_CONFIG_FOUND)
    return configPath({ RISA_CONFIG: env.RISA_CONFIG }, cwd);
  const at = checkoutRoot(cwd);
  return at && configFor({ top: at, main: mainOf(at) ?? at });
}

/**
 * What this run should run: `none` (no pin, a config that doesn't load, a checkout
 * run, or already the pinned release), `run` ROOT (the pinned release, installed in
 * HOME), or `missing` with the refusal line. COMMAND (the first word) `ask` or `asks`
 * is never missing: none instead. Reads only the config and whether the folder exists.
 * @param {{ toolRoot: string, env?: Record<string, string | undefined>, cwd?: string, home?: string, command?: string }} o
 * @returns {{ kind: "none" } | { kind: "run", root: string } | { kind: "missing", line: string }}
 */
export function pinTarget({
  toolRoot,
  env = process.env,
  cwd = process.cwd(),
  home = env.HOME || homedir(),
  command,
}) {
  const none = /** @type {const} */ ({ kind: "none" });
  const running = runningRelease(toolRoot, home);
  if (!running) return none;
  let pin;
  try {
    const file = pinnedConfig(env, cwd);
    pin = file ? loadConfig({ path: file }).config.risaVersion : null;
  } catch {
    return none;
  }
  if (!pin || bare(pin) === bare(running)) return none;
  const folder = join(home, ".risa", "releases", `v${bare(pin)}`);
  if (existsSync(join(folder, "bin", "risa"))) return { kind: "run", root: folder };
  if (command && PASS_MISSING.has(command)) return none;
  return {
    kind: "missing",
    line: `risa: this project pins v${bare(pin)} (risaVersion) but it isn't installed: risa install ${bare(pin)}`,
  };
}

const isMain = process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isMain && process.argv[2] === "target") {
  const t = pinTarget({
    toolRoot: join(dirname(fileURLToPath(import.meta.url)), ".."),
    command: process.argv[3],
  });
  if (t.kind === "run") console.log(t.root);
  if (t.kind === "missing") {
    console.error(t.line);
    process.exit(2);
  }
} else if (isMain) {
  const i = process.argv.indexOf("--root");
  const root =
    i > 0 && process.argv[i + 1] ? process.argv[i + 1] : join(dirname(fileURLToPath(import.meta.url)), "..");
  const line = pinWarningAt(root);
  if (line) console.log(line);
}
