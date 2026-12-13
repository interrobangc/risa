// machineBusy (RISA-1672, RISA-1489): whether this machine is busy, so that nothing
// relinks `risa` under running work. Busy is a live check lease holder (`lease.sh
// holders check`, in each machine repo) or a running landing (a process whose script is
// `land.sh`: `pgrep -f` finds the candidates, isLandCommand keeps those running it, not
// merely naming it as an argument, RISA-1983): a landing holds a check lease only around
// its checks, so its process counts on its own. A test fixture running `land.sh` itself
// still counts, which only puts a move off. `risa install` asks it right before its relink (install.mjs), and so does
// the machine move. Both readers are injectable; a reader that fails counts as idle,
// never as a reason to wait forever.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { machineRepos } from "./link-check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The highest numbered check slot folder under ROOT, or 0. */
const topSlot = (/** @type {string} */ root) => {
  try {
    return Math.max(
      0,
      ...readdirSync(join(root, "check"))
        .filter((n) => /^\d+$/.test(n))
        .map(Number),
    );
  } catch {
    // fallback: no check slot folder yet
    return 0;
  }
};

/**
 * `lease.sh holders check`'s output for each lease root: RISA_LEASE_ROOT when set, else
 * each machine repo's (link-check.mjs machineRepos: a repo's leases live in its main
 * checkout's .loops/.lease); "" for a root it can't read. With RISA_LEASE_ROOT set,
 * lease.sh counts no load-free slots (its test mode), so it would list only the shared
 * and short ones and miss a check in slot 4 or 5 (RISA-1873): RISA_CHECK_SLOTS is raised
 * to the highest slot folder there, so every slot that exists is listed.
 * @param {Record<string, string | undefined>} env
 */
const leaseHolders = (env) => {
  let roots = env.RISA_LEASE_ROOT ? [env.RISA_LEASE_ROOT] : [];
  if (!roots.length) roots = [...new Set(machineRepos(env))].map((repo) => join(repo, ".loops", ".lease"));
  return roots
    .map((root) => {
      const r = spawnSync("bash", [join(HERE, "..", "lease.sh"), "holders", "check"], {
        env: /** @type {NodeJS.ProcessEnv} */ ({
          ...env,
          RISA_LEASE_ROOT: root,
          RISA_CHECK_SLOTS: String(Math.max(topSlot(root), Number(env.RISA_CHECK_SLOTS) || 2)),
        }),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
      });
      return r.status === 0 ? (r.stdout ?? "") : "";
    })
    .join("\n");
};

/**
 * Whether a `pid command` line (pgrep's) runs `land.sh` as its script: the program
 * itself is a path ending in `land.sh`, or the program is a shell (bash, sh, zsh) whose
 * first argument past its `-` flags is. A line merely naming the file as an argument (a
 * formatter, grep, an editor) is not a landing (RISA-1983). pgrep joins the arguments
 * with spaces, so a script path holding one (`/a/My Projects/loops/land.sh`) reads the
 * same as a program naming a path (`/usr/bin/vim loops/land.sh`): a spaced path counts
 * only when it is absolute and EXISTS finds it.
 * @param {string} line
 * @param {(path: string) => boolean} [exists]
 * @returns {boolean}
 */
export function isLandCommand(line, exists = existsSync) {
  const cmd = line.trim().replace(/^\d+\s+/, "");
  const runs = (/** @type {string} */ rest) => {
    const path = /^(.*?(?:^|\/)land\.sh)(?: |$)/.exec(rest)?.[1];
    return !!path && (!/\s/.test(path) || (path.startsWith("/") && exists(path)));
  };
  if (runs(cmd)) return true;
  const shell = /^(?:\S*\/)?(?:bash|sh|zsh)(?:\s+-\S*)*\s+(.*)$/.exec(cmd);
  return !!shell && runs(shell[1]);
}

/**
 * pgrep's flags for `pid full-command-line` lines on PLATFORM: procps (Linux) lists
 * only the process name with -l and the full command line with -a; BSD (macOS) lists
 * the full line with -fl, where -a means ancestors.
 * @param {string} platform
 * @returns {string}
 */
export const pgrepFullLineFlags = (platform) => (platform === "linux" ? "-fa" : "-fl");

/** The `land.sh` processes other than this one, one `pid command` line each. */
const landProcs = () => {
  const r = spawnSync("pgrep", [pgrepFullLineFlags(process.platform), "(^|/)land\\.sh( |$)"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
  });
  if (r.status !== 0) return [];
  return (r.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && Number(l.split(/\s+/)[0]) !== process.pid && isLandCommand(l));
};

/**
 * Null when the machine is idle, else why it is busy: `a check runs: <holder>` for the
 * first live holder HOLDERS lists (its `lease N:` or old path lines; a stale one is
 * left out: the next taker takes it over), else `a landing runs: <process>` for the
 * first process PROCS names.
 * @param {{ env?: Record<string, string | undefined>,
 *   holders?: (env: Record<string, string | undefined>) => string,
 *   procs?: (env: Record<string, string | undefined>) => string[] }} [opts]
 * @returns {string | null}
 */
export function machineBusy({ env = process.env, holders = leaseHolders, procs = landProcs } = {}) {
  let text;
  try {
    text = holders(env) ?? "";
  } catch (e) {
    console.error(`machine-busy: couldn't read the check lease holders: ${/** @type {Error} */ (e).message}`);
    text = "";
  }
  const held = text
    .split("\n")
    .map((l) => /^\s+((?:lease \d+|old path)[^:]*):\s*(.*)$/.exec(l))
    .find((m) => m && !/^stale\b/.test(m[2]));
  if (held) return `a check runs: ${held[2].trim()}`;
  /** @type {string[]} */
  let landings;
  try {
    landings = procs(env) ?? [];
  } catch (e) {
    console.error(`machine-busy: couldn't list the landing processes: ${/** @type {Error} */ (e).message}`);
    landings = [];
  }
  return landings.length ? `a landing runs: ${landings[0]}` : null;
}

/**
 * Install's busy check, the one both `risa install`'s relink and a failed upgrade's
 * rollback relink run: null with RISA_BUSY_CHECK=off, else machineBusy over ENV.
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function installBusy(env) {
  return env.RISA_BUSY_CHECK === "off" ? null : machineBusy({ env });
}
