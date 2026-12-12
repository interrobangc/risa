// A project's readiness on this machine (fleet-placement, RISA-1194): whether the
// project whose main checkout is MAIN can run a start here and, when not, every reason
// in words. The checkout is there and is a git repo; its project config loads; its
// work switch is on; the release it pins (`risaVersion`) is installed; its trunk is
// clean (tracked files: untracked ones block no fast-forward), checked out, and neither
// ahead of nor behind origin's after a fetch (`fetch: false` reads the last fetched
// copy; a failed fetch reads it too). The first three stop the reading: past them
// nothing else can be read. The probes (git, the disk) are injected; the defaults are
// real. The project is named as the fleet names it (peers.mjs storeNameOf), else the
// checkout's folder.
//
// Not `landing/ready.sh`, the ready-to-land report for a PRD branch (`risa ready <topic>`):
// this one is `risa fleet ready` (fleet.mjs's `ready` verb, through readyCli).
//
//   risa fleet ready [<project>] [--json] [--no-fetch]   each repo the machine config
//       lists (or the one named): `✓ <project>  <main>`, or `✗ …` and a `- <why>` line
//       per reason; --json one object per repo per line; exit 1 when any is unready,
//       2 on a usage error, an unknown project or no machine config. `node ready.mjs …`
//       runs the same.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { CONFIG_NAME, ConfigError, configIn, loadConfig } from "../config/config.mjs";
import { isMain } from "../shared/is-main.mjs";
import { MachineConfigError, loadMachineConfig, machineConfigPath, workSwitch } from "../config/machine.mjs";
import { storeNameOf } from "../fleet/peers.mjs";

/**
 * @typedef {{ project: string, main: string, ready: boolean, why: string[] }} Readiness
 * @typedef {{
 *   exists: (path: string) => boolean,
 *   isRepo: (main: string) => boolean,
 *   fetch: (main: string, trunk: string) => void,
 *   dirty: (main: string) => number,
 *   branch: (main: string) => string | null,
 *   counts: (main: string, trunk: string) => { ahead: number, behind: number } | null,
 * }} Probes
 */

/** git in DIR, its trimmed output; throws on a failure. @param {string} dir @param {string[]} args */
const git = (dir, args, timeout = 15000) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout,
  }).trim();

/** @type {Probes} */
export const realProbes = {
  exists: (path) => existsSync(path),
  isRepo: (main) => {
    try {
      return git(main, ["rev-parse", "--is-inside-work-tree"]) === "true";
    } catch {
      return false;
    }
  },
  fetch: (main, trunk) => {
    try {
      git(main, ["fetch", "--quiet", "origin", trunk], 60000);
    } catch {
      // Best effort: the last fetched copy is read.
    }
  },
  dirty: (main) => {
    const out = git(main, ["status", "--porcelain", "--untracked-files=no"]);
    return out ? out.split("\n").length : 0;
  },
  branch: (main) => {
    try {
      return git(main, ["symbolic-ref", "--quiet", "--short", "HEAD"]) || null;
    } catch {
      return null;
    }
  },
  counts: (main, trunk) => {
    try {
      const [ahead, behind] = git(main, [
        "rev-list",
        "--left-right",
        "--count",
        `refs/heads/${trunk}...refs/remotes/origin/${trunk}`,
      ])
        .split(/\s+/)
        .map(Number);
      return { ahead, behind };
    } catch {
      return null;
    }
  },
};

/** The releases folder: RISA_RELEASES_DIR, else HOME's .risa/releases. @param {Record<string, string | undefined>} env */
const releasesDir = (env) => env.RISA_RELEASES_DIR ?? join(env.HOME || homedir(), ".risa", "releases");

/** A version without its `v` prefix. @param {unknown} v */
const bare = (v) => String(v).trim().replace(/^v/, "");

/**
 * The readiness of the project whose main checkout is MAIN.
 * @param {{ main: string, env?: Record<string, string | undefined>, probes?: Partial<Probes>,
 *   fetch?: boolean, machine?: import("../config/machine.mjs").Machine | null }} facts MACHINE: the
 *   machine config for the work switch (default: loadMachineConfig's)
 * @returns {Readiness}
 */
export function readinessOf({ main, env = process.env, probes = {}, fetch = true, machine }) {
  const p = { ...realProbes, ...probes };
  /** @type {string[]} */
  const why = [];
  const out = (/** @type {string} */ project) => ({ project, main, ready: why.length === 0, why });
  const folder = basename(main);
  if (!p.exists(main)) {
    why.push(`no checkout at ${main}`);
    return out(folder);
  }
  if (!p.isRepo(main)) {
    why.push(`${main} isn't a git repo`);
    return out(folder);
  }
  let config;
  try {
    config = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env }).config;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    why.push(`its project config doesn't load (${e.problems.join("; ")})`);
    return out(folder);
  }
  const sw = workSwitch({ main, config, machine, env });
  if (!sw.on) why.push(`its work switch is off (${sw.why})`);
  if (config.risaVersion) {
    const dir = join(releasesDir(env), `v${bare(config.risaVersion)}`);
    if (!p.exists(dir))
      why.push(`the release it pins isn't installed (${dir}): \`risa install ${bare(config.risaVersion)}\``);
  }
  const trunk = config.branches.trunk;
  if (fetch) p.fetch(main, trunk);
  const dirty = p.dirty(main);
  if (dirty) why.push(`its checkout has uncommitted changes (${dirty} file(s))`);
  const on = p.branch(main);
  if (on !== trunk) why.push(`it isn't on ${trunk} (${on ? `on ${on}` : "no branch checked out"})`);
  const c = p.counts(main, trunk);
  if (!c) why.push(`no origin/${trunk} to compare ${trunk} with`);
  else {
    if (c.ahead) why.push(`${trunk} is ${c.ahead} commit(s) ahead of origin/${trunk}`);
    if (c.behind) why.push(`${trunk} is ${c.behind} commit(s) behind origin/${trunk}`);
  }
  return out(storeNameOf(config));
}

/**
 * The readiness of each repo the machine config lists, in its order; none without one.
 * Throws the machine config's MachineConfigError.
 * @param {{ env?: Record<string, string | undefined>, probes?: Partial<Probes>, fetch?: boolean,
 *   machine?: import("../config/machine.mjs").Machine | null }} [opts]
 * @returns {Readiness[]}
 */
export function readyAll({ env = process.env, probes, fetch = true, machine } = {}) {
  const m = machine === undefined ? loadMachineConfig({ env }) : machine;
  if (!m) return [];
  return m.repos.map((r) => readinessOf({ main: r.path, env, probes, fetch, machine: m }));
}

/** A readiness in lines: the mark, the project and checkout, then each reason. @param {Readiness} r */
export const readinessLines = (r) => [
  `${r.ready ? "✓" : "✗"} ${r.project}  ${r.main}`,
  ...r.why.map((w) => `  - ${w}`),
];

/**
 * The CLI: its output lines and exit code.
 * @param {string[]} args
 * @param {{ env?: Record<string, string | undefined>, probes?: Partial<Probes> }} [opts]
 * @returns {{ out: string[], err: string[], code: number }}
 */
export function readyCli(args, { env = process.env, probes } = {}) {
  const usage = "usage: risa fleet ready [<project>] [--json] [--no-fetch]";
  const json = args.includes("--json");
  const fetch = !args.includes("--no-fetch");
  const rest = args.filter((a) => a !== "--json" && a !== "--no-fetch");
  if (rest.length > 1 || rest.some((a) => a.startsWith("-"))) return { out: [], err: [usage], code: 2 };
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return { out: [], err: [`ready: the machine config doesn't load (${e.problems.join("; ")})`], code: 2 };
  }
  if (!machine)
    return {
      out: [],
      err: [
        `ready: no machine config (${machineConfigPath(env) ?? "RISA_MACHINE_CONFIG is empty"}), so no repos`,
      ],
      code: 2,
    };
  let all = readyAll({ env, probes, fetch, machine });
  const [name] = rest;
  if (name) {
    all = all.filter((r) => r.project === name || basename(r.main) === name);
    if (!all.length)
      return {
        out: [],
        err: [`ready: no project ${name} in ${machine.path}`],
        code: 2,
      };
  }
  const out = json ? all.map((r) => JSON.stringify(r)) : all.flatMap(readinessLines);
  return { out, err: [], code: all.every((r) => r.ready) ? 0 : 1 };
}

if (isMain(import.meta.url)) {
  const { out, err, code } = readyCli(process.argv.slice(2));
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
  process.exit(code);
}
