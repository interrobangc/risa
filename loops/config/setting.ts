// A declared setting's value (settings.ts): the project's config's, else the machine's, else its
// default. A config that doesn't load gives neither, with one line on stderr, so a command that only
// needs the number still works.
import { ConfigError, configPath, loadConfig } from "./config.ts";
import { loadMachineConfig } from "./machine.ts";
import { SETTINGS } from "./settings.ts";

type Env = Record<string, string | undefined>;

/** The lines said already: a process reads a setting often. */
const told = new Set<string>();
const say = (line: string) => {
  if (told.has(line)) return;
  told.add(line);
  process.stderr.write(`${line}\n`);
};

/** The value of KEY (a.b.c) in TREE, or undefined. */
const at = (tree: unknown, key: string): unknown =>
  key.split(".").reduce<any>((v, part) => (typeof v === "object" && v !== null ? v[part] : undefined), tree);

/** What READ gives, or undefined when its config can't be loaded, said once; one that isn't there is no fault. */
function valueFrom(read: () => unknown, key: string): unknown {
  try {
    return read();
  } catch (e) {
    if (e instanceof ConfigError && e.code === "ENOENT") return undefined;
    const why = String(e instanceof Error ? e.message : e).split("\n")[0];
    say(`risa: ${key}: a config didn't load, so it isn't read there: ${why}`);
    return undefined;
  }
}

/** Setting KEY's value for a command run in CWD. */
export function settingOf(key: string, env: Env = process.env, cwd: string = process.cwd()): number {
  const setting = SETTINGS.find((s) => s.key === key);
  if (!setting) throw new Error(`${key}: no settings.json declares it`);
  const project = valueFrom(() => at(loadConfig({ path: configPath(env, cwd), env }).config, key), key);
  const machine =
    project === undefined && setting.machine
      ? valueFrom(() => at(loadMachineConfig({ env })?.settings, key), key)
      : undefined;
  return (project ?? machine ?? setting.default) as number;
}
