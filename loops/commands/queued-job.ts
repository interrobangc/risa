// A job's heavy command waits its turn in the machine's check queue (RISA-5772): `risa job` runs it
// under a check lease (`risa lease run`), whoever started it and whatever its prompt says, so that a
// builder's whole lint, types or folders of tests never run beside the queue. Light ones (the changed
// code's own test files, lint on the files changed) start at once.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../config/config.ts";
import { JobRefusal } from "../jobs/door.ts";
import { type Lease, listLeases } from "../queueing/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { leaseRoot, machineLeases } from "../shared/lease-root.ts";
import { machineConfigPath } from "../shared/machine-path.ts";
import { noted } from "../shared/noted-run.ts";
import { processProbe, startOf } from "../shared/processes.ts";
import { shellWord } from "../shared/rerun-words.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { type HeavyProject, LEASE_KINDS, checkWeight } from "../testing/door.ts";

type Env = Record<string, string | undefined>;

const LEASE_RUN = fileURLToPath(new URL("../lease-run.sh", import.meta.url));
const LIB = fileURLToPath(new URL("../shared/lib.sh", import.meta.url));

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The body of the script NAME in DIR's package.json, or the nearest one above it; an unreadable one is said, its script's name still telling. */
function scriptIn(dir: string, name: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    const file = join(at, "package.json");
    if (existsSync(file)) {
      try {
        const body = JSON.parse(readFileSync(file, "utf8")).scripts?.[name];
        return typeof body === "string" ? body : null;
      } catch (e) {
        console.error(`job: ${file} can't be read, so its scripts aren't known: ${words(e)}`);
        return null;
      }
    }
    if (dirname(at) === at) return null;
  }
}

/** The project CWD is in, as the judge asks of it. */
function projectAt(env: Env, cwd: string): HeavyProject {
  const scriptOf = (name: string, dir: string) => scriptIn(resolve(cwd, dir), name);
  const isFile = (path: string, dir: string) =>
    statSync(resolve(cwd, dir, path), { throwIfNoEntry: false })?.isFile() ?? false;
  const path = configPath(env, cwd);
  if (!existsSync(path)) return { scriptOf, isFile, whole: [] };
  try {
    const c = loadConfig({ path, env }).config.commands ?? {};
    const whole = [c.check, c.quickCheck, c.staticCheck, c.projectTests, c.typecheck, c.lint, c.toolingTests];
    return { scriptOf, isFile, whole: whole.filter((w): w is string => typeof w === "string") };
  } catch (e) {
    console.error(`job: ${path} can't be read, so the project's own checks aren't known: ${words(e)}`);
    return { scriptOf, isFile, whole: [] };
  }
}

/** What a check lease gives its command: a check's own ("<kind> <N> <pid>"), a load run's pid and its free cores. */
const HELD = ["RISA_LEASE_HELD", "RISA_LEASE_RUN", "RISA_FREE_CORES"];

/** All a command under a check lease reads of it, in a quiet run too, and where its leases are. */
const OF_LEASE = [
  ...HELD,
  "RISA_LEASE_ROOT",
  "RISA_LEASE_QUEUED",
  "RISA_LEASE_QUIET_RUN",
  "RISA_QUIET",
  "RISA_QUIET_LOAD",
];

/**
 * Drops from ENV the lease its caller runs under, for a job that may outlive it (one started, put off, or
 * run for no longer than a time given): such a job takes its own.
 */
export function leaveLease(env: Env): void {
  for (const name of HELD) delete env[name];
}

/** The check leases held now in the folder ROOT. */
const heldNow = (root: string, env: Env): Lease[] =>
  listLeases(root, { kinds: LEASE_KINDS, only: ["check"], env }).filter(
    (l) => l.role === "holder" && l.alive,
  );

/** Whether ENV puts its leases in a checkout's own folder: it names none, and has no machine config. */
const inCheckout = (env: Env) => !env.RISA_LEASE_ROOT && machineLeases(env) === null;

/**
 * The main checkout lease-run.sh takes its leases in, run in CWD: shared/lib.sh's own answer, asked of it,
 * since it may be the tool's checkout and not CWD's (RISA-5847).
 */
function shellMain(env: Env, cwd: string): string {
  const ask = 'lib_base_only=1; source "$1" >&2; printf %s "$main"';
  const r = spawnSync("bash", ["-c", ask, "lease-main", LIB], {
    ...{ cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    env: env as NodeJS.ProcessEnv,
  });
  if (r.status === 0) return r.stdout;
  throw new JobRefusal(
    `where the check leases are can't be told: ${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}`,
  );
}

/** Where ENV's leases are, for a command in CWD. */
const rootFor = (env: Env, cwd: string) =>
  resolve(cwd, leaseRoot(inCheckout(env) ? shellMain(env, cwd) : "", env));

/** The check lease ENV's caller, in CWD, runs under, while its holder still has it: one given back mid-run covers nothing. */
export function callersLease(env: Env, cwd: string): Lease | null {
  const pid = /^check \d+ (\d+)$/.exec(env.RISA_LEASE_HELD ?? "")?.[1] ?? env.RISA_LEASE_RUN;
  return (pid && heldNow(rootFor(env, cwd), env).find((l) => l.pid === Number(pid))) || null;
}

/**
 * The command that runs RUN under a check lease when CMD, typed in CWD, is heavy; null when it isn't, or
 * when leases are off. Under a lease of its caller's that outlasts it, it takes none, since a second would
 * wait on the first, but what it leaves running is still ended (RISA-5817), one mixed as below too. It stays in the job's process
 * group, so a stop reaches it. RUN: CMD, or what is run in its place. One that mixes heavy commands with
 * one that takes its own lease is refused where ours is taken: that one would wait on it.
 * REARM: the tick may start it again (RISA-5810), from an environment that knows nothing of the caller. So
 * its command names the caller's lease and the process that waits on the job, this one, and looks for both
 * at each start (RISA-5816): while they last it runs under that lease; else it takes its own. Either way
 * its leases are where its caller's are, and nothing the tick has of a lease reaches it.
 */
export function queued(cmd: string[], run: string[], env: Env, cwd: string, rearm = false): string[] | null {
  if (env.RISA_LEASES === "off") return null;
  const lease = callersLease(env, cwd);
  const weight = checkWeight(cmd, projectAt(env, cwd));
  const label = cmd.join(" ").replace(/\s+/g, " ").slice(0, 120);
  if (weight === "mixed" && (!lease || rearm))
    throw new JobRefusal(
      `\`${label}\` has a heavy check beside a command that waits its own turn for a lease: start them as two jobs, or put \`risa lease run -- \` before each heavy one`,
    );
  if (weight !== "heavy" && weight !== "mixed") return null;
  const under = ["bash", LEASE_RUN, "run", "--in-group"];
  const rest = ["--label", label, "--", ...noted(run)];
  if (!rearm) return [...under, ...(lease ? ["--borrow"] : []), ...rest];
  // Whatever a start finds of a lease is another's: it goes, for what this caller has. Where the leases are
  // is told as the caller has it: a folder named for one alone changes the slots there are (kinds.ts kindSlots).
  const set = (name: string, value: string) => `export ${shellWord(`${name}=${value}`)}; `;
  const root = rootFor(env, cwd);
  const where =
    set("RISA_MACHINE_CONFIG", machineConfigPath(env) ?? "") +
    (env.RISA_LEASE_ROOT ? set("RISA_LEASE_ROOT", root) : "");
  // Of a lease that is gone, its holder's name would keep the job's own from being seen.
  const own = OF_LEASE.filter((name) => name !== "RISA_LEASE_ROOT" && (lease || !HELD.includes(name)));
  const keep = own.map((name) => (env[name] ? set(name, env[name]) : "")).join("");
  const held = lease && [root, lease.pid, lease.started, process.pid, startOf(process.pid)];
  const self = [process.execPath, ...TS_HOOK_ARGS, fileURLToPath(import.meta.url), "held"];
  const look = held && [...self, ...held.map(String)].map(shellWord).join(" ");
  const either = look ? `if ${look}; then ${keep}borrow=--borrow; fi; ` : keep;
  // `exec`, so lease-run.sh is the job's own command, as its clean-up needs.
  const script = `unset ${OF_LEASE.join(" ")}; ${where}borrow=; ${either}exec ${under.map(shellWord).join(" ")} $borrow "$@"`;
  return ["bash", "-c", script, "queued-job", ...rest];
}

/** ARGS, a job's words, with a heavy follow-up (`--then`) under a check lease as its command is; REARM as `queued`'s. */
export function queuedThen(args: string[], env: Env, cwd: string, rearm = false): string[] {
  const out = [...args];
  for (let i = 0; i < out.length && out[i] !== "--"; i += out[i] === "--rearm" ? 1 : 2) {
    const then = out[i + 1];
    if (out[i] !== "--then" || !then) continue;
    const cmd = ["bash", "-c", then];
    const lease = queued(cmd, cmd, env, cwd, rearm);
    if (lease) out[i + 1] = lease.map(shellWord).join(" ");
  }
  return out;
}

// `queued-job.ts held <the leases' folder> <holder's pid> <the lease's start> <waiter's pid> <its start>`: a
// saved command's look, as it starts, for the lease it was started under and the process that waits on it.
if (isMain(import.meta.url)) {
  const [root = "", pid, started, waiter, since] = process.argv.slice(3);
  const lease = heldNow(root, process.env).some((l) => `${l.pid}` === pid && `${l.started}` === started);
  const wait = lease ? processProbe(Number(waiter)) : null;
  const at = wait?.state === "running" ? startOf(Number(waiter)) : null;
  const unread =
    wait?.state === "unknown"
      ? wait.cause
      : wait?.state === "running" && (at === null || since === "null")
        ? "no start time"
        : null;
  if (unread)
    console.error(
      `job: its wait, pid ${waiter}, can't be read (${unread}): it takes a lease of its own, not its caller's`,
    );
  process.exit(at !== null && `${at}` === since ? 0 : 1);
}
