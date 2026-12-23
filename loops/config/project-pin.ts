// The release a project pins, `risaVersion`, read leniently (RISA-1225): the file parsed as loadConfig
// parses it, its risaVersion checked alone, never the rest of its keys, so an older release follows a
// pin in a config using a key only the pinned release knows. What follows it is fleet's (its pin.ts).
import { readFileSync } from "node:fs";
import { checkoutRoot, configPath, isVersion } from "./config.ts";
import { configFor, mainOf } from "./machine.ts";

/**
 * The pin in the config FILE: its risaVersion, or null when it has none. Lenient
 * (RISA-1225): the file read and parsed as loadConfig does, but no other key checked,
 * so a key only a newer release knows never hides the pin. Throws for a file that
 * isn't there, isn't a JSON object, or whose risaVersion isn't a version (the loader's
 * check: a v prefix is none).
 */
export function pinIn(file: string): string | null {
  return pinInText(readFileSync(file, "utf8"), file);
}

/**
 * The pin in TEXT, a config FILE's contents (another commit's copy, say), as pinIn
 * reads it: null when it has none; throws as pinIn does.
 */
export function pinInText(text: string, file: string): string | null {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${file}: not a config object`);
  if (raw.risaVersion === undefined || raw.risaVersion === null) return null;
  if (!isVersion(raw.risaVersion)) throw new Error(`${file}: risaVersion isn't a version`);
  return String(raw.risaVersion);
}

/**
 * The config this run's pin comes from: RISA_CONFIG when it is a pin (one equal to
 * RISA_CONFIG_FOUND is an inherited found mark, as lib.sh's find_repo reads it, and
 * counts as unset), else CWD's checkout's config, else its main checkout's (RISA-1161:
 * configFor, as `machine.ts repo` reads a worktree with none of its own), else null
 * (outside a checkout).
 */
export function pinnedConfig(env: Record<string, string | undefined>, cwd: string) {
  if (env.RISA_CONFIG && env.RISA_CONFIG !== env.RISA_CONFIG_FOUND)
    return configPath({ RISA_CONFIG: env.RISA_CONFIG }, cwd);
  const at = checkoutRoot(cwd);
  return at && configFor({ top: at, main: mainOf(at) ?? at });
}
