// A job's heavy command waits its turn in the machine's check queue (RISA-5772): `risa job` runs it
// under a check lease (`risa lease run`), whoever started it and whatever its prompt says, so that a
// builder's whole lint, types or folders of tests never run beside the queue. Light ones (the changed
// code's own test files, lint on the files changed) start at once.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig } from "../config/config.ts";
import { type HeavyProject, isHeavy } from "../testing/door.ts";

type Env = Record<string, string | undefined>;

const LEASE_RUN = fileURLToPath(new URL("../lease-run.sh", import.meta.url));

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
  const scriptOf = (name: string, dir: string | null) => scriptIn(resolve(cwd, dir ?? "."), name);
  const path = configPath(env, cwd);
  if (!existsSync(path)) return { scriptOf, whole: [] };
  try {
    const c = loadConfig({ path, env }).config.commands ?? {};
    const whole = [c.check, c.quickCheck, c.staticCheck, c.projectTests, c.typecheck, c.lint, c.toolingTests];
    return { scriptOf, whole: whole.filter((w): w is string => typeof w === "string") };
  } catch (e) {
    console.error(`job: ${path} can't be read, so the project's own checks aren't known: ${words(e)}`);
    return { scriptOf, whole: [] };
  }
}

/** What a lease gives its command: a check's, a load run's. */
const HELD = ["RISA_LEASE_HELD", "RISA_FREE_CORES", "RISA_LEASE_RUN", "RISA_CHECK_STATE"];

/**
 * Drops from ENV the lease its caller runs under, for a job that may outlive it (one started, or run for
 * no longer than a time given): such a job takes its own.
 */
export function leaveLease(env: Env): void {
  for (const name of HELD) delete env[name];
}

/**
 * The command that runs RUN under a check lease when CMD, typed in CWD, is heavy; null when it isn't,
 * or when leases are off or its caller holds one that outlasts it: a second would wait on the first.
 * RUN: CMD, or what is run in its place. It stays in the job's process group, so a stop reaches it.
 */
export function queued(cmd: string[], run: string[], env: Env, cwd: string): string[] | null {
  if (env.RISA_LEASES === "off" || HELD.some((name) => env[name]) || !isHeavy(cmd, projectAt(env, cwd)))
    return null;
  const label = cmd.join(" ").replace(/\s+/g, " ").slice(0, 120);
  return ["bash", LEASE_RUN, "run", "--in-group", "--label", label, "--", ...run];
}

/** ARGS, a job's words, with a heavy follow-up (`--then`) under a check lease as its command is. */
export function queuedThen(args: string[], env: Env, cwd: string): string[] {
  const out = [...args];
  for (let i = 0; i < out.length && out[i] !== "--"; i += out[i] === "--rearm" ? 1 : 2) {
    const then = out[i + 1];
    if (out[i] !== "--then" || !then) continue;
    const cmd = ["bash", "-c", then];
    const lease = queued(cmd, cmd, env, cwd);
    if (lease) out[i + 1] = lease.map((w) => `'${w.replaceAll("'", "'\\''")}'`).join(" ");
  }
  return out;
}
