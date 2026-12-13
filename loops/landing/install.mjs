// `risa install <version>` (RISA-1017): a release, cloned (shallow, at its tag) into
// ~/.risa/releases/v<version> from `--from`, else the running tool's own `origin`; a
// folder already at that tag's commit is reused, one at any other commit refused. The
// tag's commit is read first (a source without the tag is refused before cloning), and
// a fresh clone at any other commit (`--branch` takes a same-named branch over the tag)
// is removed and refused (RISA-1162). The clone goes to a folder of the run's own
// (`.v<version>.<pid>.tmp` beside it), renamed into place: a second install of the same
// release at once reuses the first's folder when it is at the tag's commit, and a failure
// removes only the run's own folder (RISA-1538).
// Then the release's optional peers (installDeps): Risa has no runtime dependencies,
// only optional peers (the hub's `postgres` client), which a consumer project's
// package manager never installs. For each one the folder lacks (no node_modules/<name>
// in it or in loops/), one PEERS_COMMAND run in the folder installs that exact version
// into loops/node_modules, where Node finds it from loops/*.mjs, and changes neither
// the folder's package.json nor its lockfile: the release's git tree stays clean. It
// runs on a fresh clone and a reused folder alike (the first release with a peer is
// cloned by an older release's install, which installs nothing, so its own
// `risa install <same version>` fetches them, and that same command repairs a folder
// whose peers are gone). A missing npm or a failed run is a warning naming the command
// and the folder; the install still succeeds, unless this machine's hub is a postgres
// URL (machine.mjs hubUrlOf), whose driver is the peer: then it refuses (exit 2) before
// the machine check, naming the command, the folder and the rerun, and links nothing
// (RISA-1678).
// Then the new folder's machine check (loops/machine.mjs check: the git floor and the
// machine config). It prints the folder, then relinks (RISA-1456; link-check.mjs's
// relink): a missing ~/.local/bin/risa, or one running an older installed release, is
// pointed at the new folder (a pinned project runs its pin whatever the link says); a
// newer one or a dev checkout's link is left, and the line says why. `--no-link` skips
// it and prints the line that links it instead. Nothing else in ~/.local/bin is touched.
// Right before the relink's write, the machine is checked for running work
// (machine-busy.mjs machineBusy: a check lease holder, a landing process; RISA-1489):
// busy, the link is left, `link=waits: <why>` printed and the install exits 75, the
// folder kept, so running it again links (RISA_BUSY_CHECK=off skips the check: a
// test's, or a relink the user forces). A relink then reinstalls an installed
// autostart job from the new release for the job's own project dir (the ship's notify
// steps: the release's autostart installer's otherRelease and jobMainOf, `install --main
// <dir>` run there; autostartScript finds it in either place a release keeps it),
// which restarts the watchdog on the new release (RISA-1672). The dispatcher is never
// stopped: one started from a release follows the link and re-execs on the new release
// at its next tick (dispatch.mjs followsLink, staleness; RISA-981). `--no-link` skips
// every one of these machine steps; the ship's smoke install passes it, so only a hand
// install and the machine move wait for a busy machine.
// A relink then names each managed tender and coordinator on an older release in each
// machine repo that runs the link with its work switch on, which that repo's dispatcher
// cycles on its next tick (RISA-1559; release-cycle.mjs cycleAfterRelink), a line each.
// Last, on every run without `--no-link` (relinked, link left or waiting), each machine
// repo's `hooks.install` runs in its main checkout (install-hooks.ts, RISA-1801): a line
// each, a `warning=` line naming any that failed; the exit code is unchanged.
// bin/risa routes here before it loads any config or resolves any pin, so it runs in a
// project whose pinned release is the one missing.
//
//   node install.mjs install <version> [--from <url>] [--no-link]
//     install=<folder> (or reused=<folder>), then link=relinked ~/.local/bin/risa: v<x> → v<version>
//     (or link=left …: <why>; with --no-link, link=ln -sf <folder>/bin/risa ~/.local/bin/risa)
//     then, relinked, autostart=reinstalled <dir> (or autostart=none, =current <dir>,
//     =failed …), then release-cycle <kind> (<repo>): … for each session the dispatcher
//     will cycle; then hook=<where> ok|failed (…)|skipped (…) for each install step
//     exit 75 with link=waits: <why> on a busy machine; 2 with one line on a refusal; 3 when the machine check finds only account
//     link problems (machine.mjs's ACCOUNT_LINKS_EXIT: the machine's, not the release's)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** `risa install --help`: the usage. */
const INSTALL_USAGE = `risa install <version> [--from <url>] [--no-link]
  clone release v<version> into ~/.risa/releases/v<version> (from --from, else this tool's origin), install
  its optional peers, run its machine check and relink ~/.local/bin/risa to it (--no-link: print the line
  that links it instead); exit 75 when the machine is busy (run it again to link), 2 on a refusal`;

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
export const gitLine = (/** @type {string} */ stderr) => {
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
    // fallback: a path that doesn't exist resolves lexically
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

/**
 * The command, run in a release folder, that installs PEERS ({ name, version }) at
 * their exact versions into loops/node_modules. npm ships with node; `--prefix loops`
 * keeps it off the release's own package.json, which would install the whole dev tree
 * (`--omit=dev` would then drop a peer also listed as a dev dependency), and
 * `--no-save --no-package-lock` write no package.json or lockfile there. The one
 * definition: hub-db.mjs names the same command when the client is missing.
 * @param {{ name: string, version: string }[]} peers
 */
export const peersCommand = (peers) => [
  "npm",
  "install",
  "--prefix",
  "loops",
  "--no-save",
  "--no-package-lock",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  ...peers.map((p) => (p.version ? `${p.name}@${p.version}` : p.name)),
];

/**
 * The optional peers in DIR's package.json (`peerDependencies` marked optional in
 * `peerDependenciesMeta`), each with the version it pins; none when it has no
 * readable package.json.
 * @param {string} dir @returns {{ name: string, version: string }[]}
 */
export function optionalPeers(dir) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
      console.error(
        `install: reading ${join(dir, "package.json")} failed: ${/** @type {Error} */ (e).message}`,
      );
    return [];
  }
  const peers = pkg?.peerDependencies;
  if (!peers || typeof peers !== "object") return [];
  return Object.entries(peers)
    .filter(
      ([name, version]) => typeof version === "string" && pkg.peerDependenciesMeta?.[name]?.optional === true,
    )
    .map(([name, version]) => ({ name, version }));
}

/** Whether DIR has NAME installed where Node finds it from loops/. */
const hasPeer = (/** @type {string} */ dir, /** @type {string} */ name) =>
  existsSync(join(dir, "node_modules", name)) || existsSync(join(dir, "loops", "node_modules", name));

/**
 * What fixes NAME missing from the release at DIR, for hub-db.mjs's HubDown: `risa
 * install <DIR's version>` first (a repair: it re-runs installDeps on the folder, and is
 * a `risa` command an agent may run; RISA-1678), then the peersCommand line with NAME's
 * pinned version (else the bare name) and DIR. With no version in DIR's package.json,
 * the npm line alone.
 * @param {string} dir @param {string} name
 */
export function peerRepairLine(dir, name) {
  const npm = peersCommand([optionalPeers(dir).find((p) => p.name === name) ?? { name, version: "" }]).join(
    " ",
  );
  const version = releaseVersion(dir);
  return version ? `run \`risa install ${version}\`, or \`${npm}\` in ${dir}` : `run \`${npm}\` in ${dir}`;
}

/** DIR's package.json version, or null. @param {string} dir */
function releaseVersion(dir) {
  try {
    const v = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))?.version;
    return typeof v === "string" && VERSION.test(v) ? v : null;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
      console.error(
        `install: reading ${join(dir, "package.json")} failed: ${/** @type {Error} */ (e).message}`,
      );
    return null;
  }
}

/**
 * Whether this machine's hub is a `postgres:` URL (machine.mjs hubUrlOf: RISA_HUB_URL,
 * else the machine config's hub.url, read with ENV). An unreadable machine config counts
 * as none: the machine check names it. Loaded here, not at the top, as link-check.mjs is.
 * @param {Record<string, string | undefined>} env
 */
async function usesPostgresHub(env) {
  const { hubUrlOf, loadMachineConfig } = await import("../config/machine.mjs");
  let machine = null;
  try {
    machine = loadMachineConfig({ env });
  } catch {
    // fallback: an unreadable config counts as none; the machine check below says so
  }
  return /^postgres(ql)?:/.test(hubUrlOf(machine, env) ?? "");
}

/**
 * @typedef {(cmd: string, args: string[], opts: { cwd: string }) => { status: number | null, error?: Error & { code?: string } }} DepsRunner
 */

/** @type {DepsRunner} npm's output goes to stderr: stdout carries install's own lines. */
const runDeps = (cmd, args, { cwd }) => spawnSync(cmd, args, { cwd, stdio: ["ignore", 2, 2] });

/**
 * Install the optional peers the release in DIR lacks: one peersCommand run in DIR for
 * all of them. A missing npm or a failed run logs one warning naming the command and
 * the folder, and never throws. RUN and LOG are injected for tests.
 * @param {string} dir
 * @param {{ run?: DepsRunner, log?: (line: string) => void }} [opts]
 * @returns {"none" | "present" | "installed" | "failed"}
 */
export function installDeps(dir, { run = runDeps, log = (l) => console.error(l) } = {}) {
  const peers = optionalPeers(dir);
  if (!peers.length) return "none";
  const missing = peers.filter((p) => !hasPeer(dir, p.name));
  if (!missing.length) return "present";
  const [cmd, ...args] = peersCommand(missing);
  let r;
  try {
    r = run(cmd, args, { cwd: dir });
  } catch (e) {
    r = { status: null, error: /** @type {Error} */ (e) };
  }
  if (r.status === 0 && !r.error) return "installed";
  const why =
    r.error?.code === "ENOENT"
      ? "npm isn't installed"
      : r.error
        ? r.error.message
        : `npm exited ${r.status ?? "on a signal"}`;
  log(
    `risa install: warning: the release's optional peers aren't installed (${why}): run \`${[cmd, ...args].join(" ")}\` in ${dir}`,
  );
  return "failed";
}

/** The exit code of an install that left the link for a busy machine (EX_TEMPFAIL). */
export const BUSY_EXIT = 75;

/**
 * @typedef {{ main: string | null, was?: string | null, current?: boolean }} AutostartJob
 * @typedef {(cmd: string, args: string[], opts: { cwd?: string, env: Record<string, string | undefined> }) => { status: number | null, stdout?: string, stderr?: string, error?: Error }} StepRunner
 */

/**
 * The release's autostart installer under LOOPSDIR (a release's loops/ folder):
 * <loopsDir>/dispatch/autostart.ts when it exists, else <loopsDir>/autostart.mjs when
 * that exists, else null.
 * @param {string} loopsDir
 * @returns {string | null}
 */
export function autostartScript(loopsDir) {
  for (const p of [join(loopsDir, "dispatch", "autostart.ts"), join(loopsDir, "autostart.mjs")])
    if (existsSync(p)) return p;
  return null;
}

/**
 * The installed autostart job as FOLDER's release sees it (the release's autostart
 * installer: where, runsRelease, jobMainOf): current for a pin-following job whose
 * launcher exists under HOME's installed releases, whatever release it names (RISA-1785;
 * a checkout's launcher doesn't follow the pin), so a relink reinstalls only
 * an old-form job (moving it to the new form), or null when none is installed, the host
 * has no autostart or FOLDER has no autostart installer.
 * @param {string} folder @param {Record<string, string | undefined>} env
 * @returns {Promise<AutostartJob | null>}
 */
async function autostartJob(folder, env) {
  const script = autostartScript(join(folder, "loops"));
  if (!script) return null;
  /** @type {any} */
  const a = await import(pathToFileURL(script).href);
  let w, text;
  try {
    w = a.where(env);
    text = readFileSync(w.file, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
      console.error(`install: reading the autostart job failed: ${/** @type {Error} */ (e).message}`);
    return null;
  }
  const main = a.jobMainOf(w.kind, text);
  if (a.runsRelease(w.kind, text, join(folder, "loops"), env.HOME || homedir()))
    return { main, current: true };
  return { main, was: a.jobToolOf(w.kind, text) ?? w.file };
}

/** @type {StepRunner} */
const runStep = (cmd, args, { cwd, env }) =>
  spawnSync(cmd, args, {
    cwd,
    env: /** @type {NodeJS.ProcessEnv} */ (env),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });

/**
 * After a relink to FOLDER (RISA-1672): an installed autostart job (JOB, default
 * autostartJob) on another release is reinstalled from the release's autostart installer
 * (autostartScript; none: autostart=none, whatever JOB says) with
 * `install --main <its project dir>`, run there (RUN), which restarts the watchdog on
 * the new release. Its line: `autostart=reinstalled <dir>`, `autostart=none` (no job),
 * `autostart=current <dir>` (it runs FOLDER's already) or `autostart=failed …`; never
 * throws: the install stands whatever the job does.
 * @param {string} folder
 * @param {{ env: Record<string, string | undefined>, job?: (folder: string, env: Record<string, string | undefined>) => Promise<AutostartJob | null> | AutostartJob | null, run?: StepRunner }} opts
 * @returns {Promise<string>}
 */
export async function reinstallAutostart(folder, { env, job = autostartJob, run = runStep }) {
  let j;
  try {
    j = await job(folder, env);
  } catch (e) {
    return `autostart=failed: can't read the autostart job: ${/** @type {Error} */ (e).message}`;
  }
  if (!j) return "autostart=none";
  const script = autostartScript(join(folder, "loops"));
  if (!script) return "autostart=none";
  if (!j.main)
    return `autostart=failed: the job (${j.was ?? "another release's"}) names no project dir: run risa autostart install in it`;
  if (j.current) return `autostart=current ${j.main}`;
  let r;
  try {
    r = run(process.execPath, [script, "install", "--main", j.main], {
      cwd: existsSync(j.main) ? j.main : undefined,
      env,
    });
  } catch (e) {
    r = { status: null, error: /** @type {Error} */ (e) };
  }
  if (r.status === 0 && !r.error) return `autostart=reinstalled ${j.main}`;
  const tail =
    r.error?.message ??
    `${r.stderr ?? ""}\n${r.stdout ?? ""}`
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ??
    `exit ${r.status ?? "on a signal"}`;
  return `autostart=failed ${j.main}: it still runs ${j.was ?? "another release"}: ${tail}`;
}

/**
 * The install verb: ARGV are `<version> [--from <url>] [--no-link]`; TOOL is the running tool's
 * folder. HOME, RUN (installDeps' runner), ENV (the link's and the machine config's,
 * HOME in it), BUSY (machineBusy's answer), JOB and STEP (reinstallAutostart's job
 * reader and runner) and HOOKTIMEOUTMS (each install step's timeout) are injected for tests. Resolves to the exit code: 0, or
 * BUSY_EXIT when a busy machine left the link (a refusal exits on its own).
 * @param {string[]} argv @param {string} tool
 * @param {{ home?: string, run?: DepsRunner, env?: Record<string, string | undefined>,
 *   busy?: (env: Record<string, string | undefined>) => string | null,
 *   job?: (folder: string, env: Record<string, string | undefined>) => Promise<AutostartJob | null> | AutostartJob | null,
 *   step?: StepRunner, hookTimeoutMs?: number }} [opts]
 * @returns {Promise<number>}
 */
export async function install(argv, tool, opts = {}) {
  const { home = process.env.HOME || homedir(), run } = opts;
  const noLink = argv.includes("--no-link");
  const args = argv.filter((a) => a !== "--no-link");
  const i = args.indexOf("--from");
  if (i >= 0 && !args[i + 1]) refuse("risa install: --from needs a url");
  const from = i >= 0 ? args[i + 1] : null;
  const rest = args.filter((_, j) => i < 0 || (j !== i && j !== i + 1));
  if (rest.length > 1) refuse("usage: risa install <version> [--from <url>] [--no-link]");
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
    // The clone goes to a folder of this run's own, renamed into place (RISA-1538): two
    // installs of one release at once (two commands of a machine whose pin just moved)
    // never clone into one folder, and a failure removes only this run's folder, never
    // the release another run made.
    mkdirSync(dirname(folder), { recursive: true });
    const tmp = join(dirname(folder), `.${tag}.${process.pid}.tmp`);
    rmSync(tmp, { recursive: true, force: true });
    const drop = (/** @type {string} */ line) => {
      rmSync(tmp, { recursive: true, force: true });
      refuse(line);
    };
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
      tmp,
    ]);
    if (!clone.ok) drop(`risa install: can't clone ${tag} from ${source}: ${gitLine(clone.err)}`);
    // `--branch` takes a branch named like the tag over the tag itself.
    const at = git(["rev-parse", "HEAD"], tmp).out;
    if (at !== want)
      drop(
        `risa install: the clone of ${tag} from ${source} is at ${at.slice(0, 8) || "no commit"}, not the tag's ${want.slice(0, 8)} (a branch named ${tag}?): nothing installed`,
      );
    try {
      renameSync(tmp, folder);
    } catch (e) {
      // Another run put the release in place first: reused when it is at the tag's commit.
      const theirs = existsSync(folder) ? git(["rev-parse", "HEAD"], folder).out : "";
      if (theirs !== want)
        drop(
          `risa install: can't move the clone of ${tag} to ${folder}: ${existsSync(folder) ? `it is there at ${theirs.slice(0, 8) || "no commit"}: move it aside` : /** @type {Error} */ (e).message}`,
        );
      rmSync(tmp, { recursive: true, force: true });
      verb = "reused";
    }
  }
  const env = opts.env ?? { ...process.env, HOME: home };
  // A postgres hub can't run without the driver: a failed peers install links nothing
  // (RISA-1678); with no postgres hub it stays installDeps' warning.
  if (installDeps(folder, { run }) === "failed" && (await usesPostgresHub(env))) {
    const missing = optionalPeers(folder).filter((p) => !hasPeer(folder, p.name));
    refuse(
      `risa install: ${tag} is at ${folder} but its optional peers (${missing.map((p) => p.name).join(", ")}) didn't install, and this machine's postgres hub needs them: nothing linked; fix npm, then run \`risa install ${tag.slice(1)}\` again (or \`${peersCommand(missing).join(" ")}\` in ${folder})`,
    );
  }
  const check = spawnSync(process.execPath, [join(folder, "loops", "machine.mjs"), "check"], {
    stdio: "inherit",
  });
  // Only the machine's account links (ACCOUNT_LINKS_EXIT): its own exit, which a smoke
  // tells from a release's fault (RISA-1521).
  if (check.status === 3) {
    console.error(
      `risa install: ${tag} is at ${folder} but this machine's account links have problems (above): risa account setup <name>`,
    );
    process.exit(3);
  }
  if (check.status !== 0) refuse(`risa install: ${tag} is at ${folder} but its machine check failed (above)`);
  console.log(`${verb}=${folder}`);
  // Loaded here, not at the top: hub-db.mjs imports this file, and a release copy
  // holding only the two (install-deps.test.mjs) must still load.
  const { binLink, relink } = await import("./link-check.mjs");
  const link = noLink ? null : binLink(env);
  const { installBusy } = await import("./machine-busy.mjs");
  const linked = link
    ? relink(link, folder, env, {
        before: () => (opts.busy ? opts.busy(env) : installBusy(env)),
      })
    : null;
  console.log(`link=${linked ? linked.line : `ln -sf ${folder}/bin/risa ~/.local/bin/risa`}`);
  if (!linked) return 0;
  if (linked.relinked) {
    // Relinked: the autostart job follows (RISA-1672); then each machine repo's managed
    // tender and coordinator on an older release is named; its dispatcher cycles it, pause
    // and usage respected (RISA-1559; release-cycle.mjs).
    console.log(await reinstallAutostart(folder, { env, job: opts.job, run: opts.step }));
    const { cycleAfterRelink } = await import("../sessions/release-cycle.mjs");
    cycleAfterRelink(folder, env, (l) => console.log(l));
  }
  // Last, whether it relinked, left the link or waits: the install steps (RISA-1801).
  await runProjectSteps(tag.slice(1), env, opts.hookTimeoutMs);
  return linked.waits ? BUSY_EXIT : 0;
}

/**
 * The install steps (install-hooks.ts) over the machine repos: each repo's
 * `hooks.install` in its main checkout, with hookEnv's env and RISA_INSTALL_VERSION
 * VERSION; a line each, then a `warning=` line naming any that failed. Never throws:
 * a step's failure leaves the install's exit code alone.
 * @param {string} version @param {Record<string, string | undefined>} env @param {number} [timeoutMs]
 */
async function runProjectSteps(version, env, timeoutMs) {
  const { machineRepos, repoConfigs } = await import("./link-check.mjs");
  // By URL, not a literal specifier: store/hub-db.mjs loads this module for its peer
  // repair line, so a project's node_modules copy of Risa reaches it, and Node won't strip
  // a .ts file's types there; this path runs only from a release folder (`risa install`),
  // never node_modules, and the node_modules guard (ts-modules.test.mjs) reads literal
  // specifiers only. Should it run there, ts-hook.mjs strips the types (RISA-2654).
  if (import.meta.url.includes("/node_modules/"))
    await import(new URL("../commands/ts-hook.mjs", import.meta.url).href);
  const hooksUrl = new URL("./install-hooks.ts", import.meta.url).href;
  const { failedWarning, hookEnv, installSteps, runInstallSteps } = await import(hooksUrl);
  const repos = [...new Set(machineRepos(env))];
  const configs = repoConfigs(repos, env);
  const { loadMachineConfig } = await import("../config/machine.mjs");
  let machine = null;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    console.log(`warning=machine install steps skipped: ${e instanceof Error ? e.message : e}`);
  }
  const lines = runInstallSteps(installSteps({ repos, configs, machine }), {
    env: hookEnv(env, { RISA_INSTALL_VERSION: version }),
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  for (const l of lines) console.log(l);
  const warning = failedWarning(lines);
  if (warning) console.log(warning);
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const [verb, ...args] = process.argv.slice(2);
  // `--help` or `-h` (before a `--`): the usage, exit 0, before any version is read.
  const end = args.indexOf("--");
  if (
    verb === "install" &&
    (end === -1 ? args : args.slice(0, end)).some((a) => a === "--help" || a === "-h")
  ) {
    console.log(INSTALL_USAGE);
    process.exit(0);
  }
  if (verb !== "install") refuse("usage: landing/install.mjs install <version> [--from <url>] [--no-link]");
  process.exitCode = await install(args, join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
}
