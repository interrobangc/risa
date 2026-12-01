// `risa install <version>` (RISA-1017): a release, cloned (shallow, at its tag) into
// ~/.risa/releases/v<version> from `--from`, else the running tool's own `origin`; a
// folder already at that tag's commit is reused, one at any other commit refused. The
// tag's commit is read first (a source without the tag is refused before cloning), and
// a fresh clone at any other commit (`--branch` takes a same-named branch over the tag)
// is removed and refused (RISA-1162).
// Then the release's runtime dependencies (installDeps): `pnpm install --prod
// --frozen-lockfile` in the folder when its package.json lists any and it has no
// node_modules yet, on a fresh clone and a reused folder alike (the first release
// with a dependency is cloned by an older release's install, which runs no pnpm, so
// its own `risa install <same version>` fetches them). A missing pnpm or a failed run
// is a warning naming the command and the folder; the install still succeeds.
// Then the new folder's machine check (loops/machine.mjs check: the git floor and the
// machine config). It prints the folder and the line that links it, and never
// touches ~/.local/bin: relinking moves every running session, so that is the user's
// step. bin/risa routes here before it loads any config or resolves any pin, so it
// runs in a project whose pinned release is the one missing.
//
//   node install.mjs install <version> [--from <url>]
//     install=<folder> (or reused=<folder>), then link=ln -sf <folder>/bin/risa ~/.local/bin/risa
//     exit 2 with one line on a refusal
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A release version: 1.2.3, with an optional pre-release or build part. */
const VERSION = /^\d+\.\d+\.\d+([-+][\w.-]+)?$/;

/**
 * Where VERSION installs and from what, or why it can't. VERSION takes or drops its
 * `v`; the source is FROM, else ORIGIN (the running tool's origin); neither: a
 * refusal naming `--from`. Pure.
 * @param {{ version?: string | null, from?: string | null, origin?: string | null, home: string }} opts
 * @returns {{ tag: string, folder: string, source: string } | { refusal: string }}
 */
export function installPlan({ version, from, origin, home }) {
  const bare = String(version ?? "")
    .trim()
    .replace(/^v/, "");
  if (!bare) return { refusal: "risa install: name a version: risa install <version> [--from <url>]" };
  if (!VERSION.test(bare)) return { refusal: `risa install: ${version} isn't a version (like 0.2.0)` };
  const source = from || origin;
  if (!source)
    return {
      refusal: "risa install: no source: this tool's folder has no origin; pass --from <url>",
    };
  const tag = `v${bare}`;
  return { tag, folder: join(home, ".risa", "releases", tag), source };
}

/**
 * TAG's commit in `git ls-remote` OUTPUT: an annotated tag's peeled commit, else the
 * tag's own; null when the tag isn't there. Pure.
 * @param {string} output @param {string} tag
 */
export function tagCommit(output, tag) {
  let found = null;
  for (const line of output.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (ref === `refs/tags/${tag}^{}`) return sha;
    if (ref === `refs/tags/${tag}`) found = sha;
  }
  return found;
}

/** Git's own line for a failure: its first `fatal:` line, else its last line. */
const gitLine = (/** @type {string} */ stderr) => {
  const lines = stderr
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => l.startsWith("fatal:")) ?? lines.at(-1) ?? "git failed";
};

/** A path with its symlinks resolved, when it exists. @param {string} p */
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** @param {string[]} args @param {string} [cwd] */
const git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: r.stderr ?? "" };
};

/** @param {string} line @returns {never} */
const refuse = (line) => {
  console.error(line);
  process.exit(2);
};

/** The command that installs a release's runtime dependencies, run in its folder. */
export const DEPS_COMMAND = ["pnpm", "install", "--prod", "--frozen-lockfile"];

/**
 * @typedef {(cmd: string, args: string[], opts: { cwd: string }) => { status: number | null, error?: Error & { code?: string } }} DepsRunner
 */

/** @type {DepsRunner} pnpm's output goes to stderr: stdout carries install's own lines. */
const runDeps = (cmd, args, { cwd }) => spawnSync(cmd, args, { cwd, stdio: ["ignore", 2, 2] });

/**
 * Install the runtime dependencies of the release in DIR: DEPS_COMMAND in DIR when its
 * package.json has a non-empty `dependencies` and DIR has no node_modules. A missing
 * pnpm or a failed run logs one warning naming the command and the folder, and never
 * throws. RUN and LOG are injected for tests.
 * @param {string} dir
 * @param {{ run?: DepsRunner, log?: (line: string) => void }} [opts]
 * @returns {"none" | "present" | "installed" | "failed"}
 */
export function installDeps(dir, { run = runDeps, log = (l) => console.error(l) } = {}) {
  let deps = {};
  try {
    deps = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies ?? {};
  } catch {
    return "none";
  }
  if (typeof deps !== "object" || !Object.keys(deps).length) return "none";
  if (existsSync(join(dir, "node_modules"))) return "present";
  const [cmd, ...args] = DEPS_COMMAND;
  let r;
  try {
    r = run(cmd, args, { cwd: dir });
  } catch (e) {
    r = { status: null, error: /** @type {Error} */ (e) };
  }
  if (r.status === 0 && !r.error) return "installed";
  const why =
    r.error?.code === "ENOENT"
      ? "pnpm isn't installed"
      : r.error
        ? r.error.message
        : `pnpm exited ${r.status ?? "on a signal"}`;
  log(
    `risa install: warning: the release's runtime dependencies aren't installed (${why}): run \`${DEPS_COMMAND.join(" ")}\` in ${dir}`,
  );
  return "failed";
}

/**
 * The install verb: ARGS are `<version> [--from <url>]`; TOOL is the running tool's
 * folder. HOME and RUN (installDeps' runner) are injected for tests.
 * @param {string[]} args @param {string} tool
 * @param {{ home?: string, run?: DepsRunner }} [opts]
 */
export function install(args, tool, { home = process.env.HOME || homedir(), run } = {}) {
  const i = args.indexOf("--from");
  if (i >= 0 && !args[i + 1]) refuse("risa install: --from needs a url");
  const from = i >= 0 ? args[i + 1] : null;
  const rest = args.filter((_, j) => i < 0 || (j !== i && j !== i + 1));
  if (rest.length > 1) refuse("usage: risa install <version> [--from <url>]");
  const origin = from ? null : git(["-C", tool, "remote", "get-url", "origin"]);
  const plan = installPlan({
    version: rest[0],
    from,
    origin: origin?.ok ? origin.out : null,
    home,
  });
  if ("refusal" in plan) refuse(plan.refusal);
  const { tag, folder, source } = plan;
  const exists = existsSync(folder);
  if (exists) {
    const top = git(["rev-parse", "--show-toplevel"], folder);
    if (!top.ok || real(top.out) !== real(folder))
      refuse(`risa install: ${folder} is there but isn't a checkout: move it aside`);
  }
  // Both refs: ls-remote matches a pattern against the whole ref's tail, so the
  // peeled `^{}` line needs its own.
  const remote = git(["ls-remote", "--tags", source, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  if (!remote.ok) refuse(`risa install: can't read ${source}'s tags: ${gitLine(remote.err)}`);
  const want = tagCommit(remote.out, tag);
  if (!want) refuse(`risa install: ${source} has no tag ${tag}`);
  let verb = "install";
  if (exists) {
    const at = git(["rev-parse", "HEAD"], folder).out;
    if (at !== want)
      refuse(
        `risa install: ${folder} is at ${at.slice(0, 8) || "no commit"}, not ${tag} (${want.slice(0, 8)}): move it aside`,
      );
    verb = "reused";
  } else {
    mkdirSync(dirname(folder), { recursive: true });
    const clone = git([
      "clone",
      "-q",
      "--depth",
      "1",
      "--branch",
      tag,
      "-c",
      "advice.detachedHead=false",
      source,
      folder,
    ]);
    if (!clone.ok) {
      rmSync(folder, { recursive: true, force: true });
      refuse(`risa install: can't clone ${tag} from ${source}: ${gitLine(clone.err)}`);
    }
    // `--branch` takes a branch named like the tag over the tag itself.
    const at = git(["rev-parse", "HEAD"], folder).out;
    if (at !== want) {
      rmSync(folder, { recursive: true, force: true });
      refuse(
        `risa install: the clone of ${tag} from ${source} is at ${at.slice(0, 8) || "no commit"}, not the tag's ${want.slice(0, 8)} (a branch named ${tag}?): nothing installed`,
      );
    }
  }
  installDeps(folder, { run });
  const check = spawnSync(process.execPath, [join(folder, "loops", "machine.mjs"), "check"], {
    stdio: "inherit",
  });
  if (check.status !== 0) refuse(`risa install: ${tag} is at ${folder} but its machine check failed (above)`);
  console.log(`${verb}=${folder}`);
  console.log(`link=ln -sf ${folder}/bin/risa ~/.local/bin/risa`);
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const [verb, ...args] = process.argv.slice(2);
  if (verb !== "install") refuse("usage: install.mjs install <version> [--from <url>]");
  install(args, join(dirname(fileURLToPath(import.meta.url)), ".."));
}
