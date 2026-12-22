// machineBusy (RISA-1672, RISA-1489): whether this machine is busy, so that nothing
// relinks `risa` under running work. Busy is a live check lease holder (queueing's
// listLeases, in each machine repo) or a running landing (a process whose script is
// `land.sh`: `pgrep -f` finds the candidates, isLandCommand keeps those running it, not
// merely naming it as an argument, RISA-1983): a landing holds a check lease only around
// its checks, so its process counts on its own. A test fixture running `land.sh` itself
// still counts, which only puts a move off. `risa install` asks it right before its relink (install.ts), and so does
// the machine move. Both readers are injectable; a reader that fails counts as idle,
// never as a reason to wait forever.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LEASE_KINDS } from "../checks/lease-kinds.ts";
import { leaseLine, listLeases } from "../queueing/door.ts";
import type { Lease } from "../queueing/door.ts";
import { machineRepos } from "./link-check.ts";

/** An environment: process.env or a test's. */
type Env = Record<string, string | undefined>;

/**
 * The live check leases, held under RISA_LEASE_ROOT when set, else in each machine repo's root
 * (link-check.ts machineRepos: a repo's leases live in its main checkout's .loops/.lease). A root
 * that can't be read has none, said on stderr.
 */
const checkLeases = (env: Env): Lease[] => {
  let roots = env.RISA_LEASE_ROOT ? [env.RISA_LEASE_ROOT] : [];
  if (!roots.length) roots = [...new Set(machineRepos(env))].map((repo) => join(repo, ".loops", ".lease"));
  return roots.flatMap((root) => {
    try {
      return listLeases(root, { kinds: LEASE_KINDS, only: ["check"], env }).filter(
        (l) => l.role === "holder",
      );
    } catch (e) {
      console.error(`machine-busy: couldn't read the leases in ${root}: ${(e as Error).message}`);
      return [];
    }
  });
};

/**
 * Whether a `pid command` line (pgrep's) runs `land.sh` as its script: the program
 * itself is a path ending in `land.sh`, or the program is a shell (bash, sh, zsh) whose
 * first argument past its `-` flags is. A line merely naming the file as an argument (a
 * formatter, grep, an editor) is not a landing (RISA-1983). pgrep joins the arguments
 * with spaces, so a script path holding one (`/a/My Projects/loops/land.sh`) reads the
 * same as a program naming a path (`/usr/bin/vim loops/land.sh`): a spaced path counts
 * only when it is absolute and EXISTS finds it.
 */
export function isLandCommand(line: string, exists: (path: string) => boolean = existsSync): boolean {
  const cmd = line.trim().replace(/^\d+\s+/, "");
  const runs = (rest: string) => {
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
 */
export const pgrepFullLineFlags = (platform: string): string => (platform === "linux" ? "-fa" : "-fl");

/** The `land.sh` processes other than this one, one `pid command` line each. */
const landProcs = (): string[] => {
  const r = spawnSync("pgrep", [pgrepFullLineFlags(process.platform), "(^|/)land\\.sh( |$)"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
  });
  if (r.status !== 0) return [];
  return (r.stdout ?? "")
    .split("\n")
    .map((l: string) => l.trim())
    .filter((l: string) => l && Number(l.split(/\s+/)[0]) !== process.pid && isLandCommand(l));
};

/**
 * Null when the machine is idle, else why it is busy: `a check runs: <holder>` for the
 * first live holder HOLDERS lists (a stale one is left out: the next taker takes it over), else `a landing runs: <process>` for the
 * first process PROCS names.
 */
export function machineBusy({
  env = process.env,
  holders = checkLeases,
  procs = landProcs,
}: { env?: Env; holders?: (env: Env) => Lease[]; procs?: (env: Env) => string[] } = {}): string | null {
  let held: Lease | undefined;
  try {
    held = holders(env).find((l) => l.alive);
  } catch (e) {
    console.error(`machine-busy: couldn't read the check leases: ${(e as Error).message}`);
  }
  if (held) return `a check runs: ${leaseLine(held)}`;
  let landings: string[];
  try {
    landings = procs(env) ?? [];
  } catch (e) {
    console.error(`machine-busy: couldn't list the landing processes: ${(e as Error).message}`);
    landings = [];
  }
  return landings.length ? `a landing runs: ${landings[0]}` : null;
}

/**
 * Install's busy check, the one both `risa install`'s relink and a failed upgrade's
 * rollback relink run: null with RISA_BUSY_CHECK=off, else machineBusy over ENV.
 */
export function installBusy(env: Env): string | null {
  return env.RISA_BUSY_CHECK === "off" ? null : machineBusy({ env });
}
