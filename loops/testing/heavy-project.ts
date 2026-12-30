// What the judge of heavy commands (heavy-command.ts) asks of the project a command is typed in: its packages'
// scripts, its files and the checks its config names.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { configPath, loadConfig } from "../config/config.ts";
import type { Project } from "./heavy-command.ts";

type Env = Record<string, string | undefined>;

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The body of the script NAME in DIR's package.json, or the nearest one above it; an unreadable one is said, its script's name still telling. */
function scriptIn(dir: string, name: string, who: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    const file = join(at, "package.json");
    if (existsSync(file)) {
      try {
        const body = JSON.parse(readFileSync(file, "utf8")).scripts?.[name];
        return typeof body === "string" ? body : null;
      } catch (e) {
        console.error(`${who}: ${file} can't be read, so its scripts aren't known: ${words(e)}`);
        return null;
      }
    }
    if (dirname(at) === at) return null;
  }
}

/** The project CWD is in, as the judge asks of it; WHO says what can't be read. */
export function projectAt(env: Env, cwd: string, who: string): Project {
  const scriptOf = (name: string, dir: string) => scriptIn(resolve(cwd, dir), name, who);
  const isFile = (path: string, dir: string) =>
    statSync(resolve(cwd, dir, path), { throwIfNoEntry: false })?.isFile() ?? false;
  const path = configPath(env, cwd);
  if (!existsSync(path)) return { scriptOf, isFile, whole: [] };
  try {
    const c = loadConfig({ path, env }).config.commands ?? {};
    const whole = [c.check, c.quickCheck, c.staticCheck, c.projectTests, c.typecheck, c.lint, c.toolingTests];
    return {
      ...{ scriptOf, isFile, light: c.light ?? [] },
      whole: whole.filter((w): w is string => typeof w === "string"),
    };
  } catch (e) {
    console.error(`${who}: ${path} can't be read, so the project's own checks aren't known: ${words(e)}`);
    return { scriptOf, isFile, whole: [] };
  }
}
