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

/** The body of the script NAME in DIR's package.json, or the nearest one above it. */
function scriptIn(dir: string, name: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    const file = join(at, "package.json");
    if (existsSync(file)) {
      try {
        const body = JSON.parse(readFileSync(file, "utf8")).scripts?.[name];
        return typeof body === "string" ? body : null;
      } catch {
        return null; // fallback: an unreadable package.json names no script; its name still tells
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
  } catch {
    return { scriptOf, whole: [] }; // fallback: a config that doesn't load; the command's own words tell
  }
}

/**
 * The command that runs RUN under a check lease when CMD, typed in CWD, is heavy; null when it isn't,
 * or when leases are off or its caller holds one: a second would wait on the first. RUN: CMD, or
 * what is run in its place.
 */
export function queued(cmd: string[], run: string[], env: Env, cwd: string): string[] | null {
  const held = env.RISA_LEASE_HELD || env.RISA_FREE_CORES || env.RISA_CHECK_STATE;
  if (env.RISA_LEASES === "off" || held || !isHeavy(cmd, projectAt(env, cwd))) return null;
  return [
    "bash",
    LEASE_RUN,
    "run",
    "--label",
    cmd.join(" ").replace(/\s+/g, " ").slice(0, 120),
    "--",
    ...run,
  ];
}
