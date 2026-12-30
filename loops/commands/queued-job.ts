// A job's heavy command waits its turn in the machine's check queue (RISA-5772): `risa job` runs it
// under a check lease (`risa lease run`), whoever started it and whatever its prompt says, so that a
// builder's whole lint, types or folders of tests never run beside the queue. Light ones (the changed
// code's own test files, lint on the files changed) start at once.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../config/config.ts";
import { JobRefusal } from "../jobs/door.ts";
import { listLeases } from "../queueing/door.ts";
import { mainOrHere } from "../shared/checkout.ts";
import { isMain } from "../shared/is-main.mjs";
import { noted } from "../shared/noted-run.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { type HeavyProject, LEASE_KINDS, checkWeight } from "../testing/door.ts";

type Env = Record<string, string | undefined>;

const LEASE_RUN = fileURLToPath(new URL("../lease-run.sh", import.meta.url));

/** WORD as a shell reads it whole. */
const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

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

/**
 * Drops from ENV the lease its caller runs under, for a job that may outlive it (one started, put off, or
 * run for no longer than a time given): such a job takes its own.
 */
export function leaveLease(env: Env): void {
  for (const name of HELD) delete env[name];
}

/** Whether ENV's caller, in CWD, runs under a check lease its holder still has: one given back mid-run covers nothing. */
export function underLease(env: Env, cwd: string): boolean {
  const pid = /^check \d+ (\d+)$/.exec(env.RISA_LEASE_HELD ?? "")?.[1] ?? env.RISA_LEASE_RUN;
  if (!pid) return false;
  const held = listLeases({ main: mainOrHere(cwd) }, { kinds: LEASE_KINDS, only: ["check"], env });
  return held.some((l) => l.role === "holder" && l.alive && l.pid === Number(pid));
}

/**
 * The command that runs RUN under a check lease when CMD, typed in CWD, is heavy; null when it isn't,
 * or when leases are off or its caller holds one that outlasts it: a second would wait on the first.
 * RUN: CMD, or what is run in its place. It stays in the job's process group, so a stop reaches it. One
 * that mixes heavy commands with one that takes its own lease is refused: that one would wait on ours.
 * REARM: the tick may start it again, when the caller's lease is long gone (RISA-5810), so its command
 * looks for that lease at each start: under it, it runs at once; else it takes its own.
 */
export function queued(cmd: string[], run: string[], env: Env, cwd: string, rearm = false): string[] | null {
  if (env.RISA_LEASES === "off") return null;
  const covered = underLease(env, cwd);
  if (covered && !rearm) return null;
  const weight = checkWeight(cmd, projectAt(env, cwd));
  const label = cmd.join(" ").replace(/\s+/g, " ").slice(0, 120);
  if (weight === "mixed")
    throw new JobRefusal(
      `\`${label}\` has a heavy check beside a command that waits its own turn for a lease: start them as two jobs, or put \`risa lease run -- \` before each heavy one`,
    );
  if (weight !== "heavy") return null;
  const take = ["bash", LEASE_RUN, "run", "--in-group", "--label", label, "--", ...noted([])];
  if (!covered) return [...take, ...run];
  // `exec`, so either is the job's own command, as lease-run.sh's clean-up needs.
  const look = [process.execPath, ...TS_HOOK_ARGS, fileURLToPath(import.meta.url), "held"].map(quoted);
  const either = `n=$1; shift; if ${look.join(" ")}; then shift "$n"; fi; exec "$@"`;
  return ["bash", "-c", either, "queued-job", String(take.length), ...take, ...run];
}

/** ARGS, a job's words, with a heavy follow-up (`--then`) under a check lease as its command is; REARM as `queued`'s. */
export function queuedThen(args: string[], env: Env, cwd: string, rearm = false): string[] {
  const out = [...args];
  for (let i = 0; i < out.length && out[i] !== "--"; i += out[i] === "--rearm" ? 1 : 2) {
    const then = out[i + 1];
    if (out[i] !== "--then" || !then) continue;
    const cmd = ["bash", "-c", then];
    const lease = queued(cmd, cmd, env, cwd, rearm);
    if (lease) out[i + 1] = lease.map(quoted).join(" ");
  }
  return out;
}

// `queued-job.ts held`: a saved command's look, as it starts, for the lease it was started under.
if (isMain(import.meta.url)) process.exit(underLease(process.env, process.cwd()) ? 0 : 1);
