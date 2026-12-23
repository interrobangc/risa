// The rules a skeptic judges by, read from the project's docs and preferences for its brief.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configIn, loadConfig, planningStore } from "../config/config.ts";
import { DocError, type PrefsReadOpts, prefsText, roleDoc } from "../roles/door.ts";
import { SkepticError } from "./verdict-values.ts";

// A role doc's section (or, with no heading, the whole doc), as `doc <role> [section]` prints it, without its first line.
const section = (
  role: string,
  heading: string | undefined,
  config: Record<string, any>,
  root: string,
): string => {
  try {
    return roleDoc(role, { config, root, section: heading }).split("\n").slice(1).join("\n").trim();
  } catch (e) {
    if (e instanceof DocError) throw new SkepticError(`the brief needs it: ${e.message}`, "doc-missing");
    throw e;
  }
};

const missing = (file: string) =>
  new SkepticError(`the brief needs ${file}, and it's missing`, "doc-missing");

/** What reads the fix topics' rules in a checkout. */
export type FixRules = (config: Record<string, any>, root: string) => { file: string; text: string | null };

const readDoc = (root: string, file: string): string => {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw missing(file);
    throw e;
  }
};

/**
 * The rules a skeptic judges by, as the docs have them today. A doc that lost
 * its rule is refused: a brief without the never list must not go out. The
 * preferences doc is read by its home (loops/roles/prefs-home.ts: the planning store's
 * copy, fetching first, else the checkout's `paths.preferences`); a store it can't
 * read throws its StoreError.
 * @param root the checkout whose docs to read
 * @param fixRules the fix topics' rules in ROOT (planning's fixRules): the file's name, and its text or
 *   null with none; called after the preferences are read, so the first doc missing is the one named
 * @param config its project config (by default, the one in ROOT
 *   in either form: configIn; none there, or both, is the loader's ConfigError)
 * @param opts how the doc's home is
 *   read (`fetch: false`: the store's last fetched copy, no network)
 */
export function readRules(
  root: string,
  fixRules: FixRules,
  config: Record<string, any> = loadConfig({ path: configIn(root) ?? root }).config,
  opts: PrefsReadOpts = {},
): { preferences: string; neverList: string; whatToAsk: string; fixesRules: string; sliceRules: string } {
  const prefsPath = config.paths?.preferences;
  if (!prefsPath)
    throw new SkepticError("the brief needs the preferences doc, and the config names none", "doc-unnamed");
  // Without inbox.planning the home is the checkout's file (prefs-home.ts says so too).
  const preferences = planningStore(config) ? prefsText(config, root, opts) : readDoc(root, prefsPath);
  if (preferences === null) throw missing(prefsPath);
  const { file, text: fixes } = fixRules(config, root);
  if (fixes === null) throw missing(file);
  const silence = preferences.split("\n").find((l: string) => l.includes("**Default on silence:**")) ?? "";
  const never = /Never \(`--waits`\):\s*(.+?)\s*\([^()]*\d{4}-\d{2}-\d{2}\)\s*$/.exec(silence)?.[1];
  if (!never) throw new SkepticError(`${prefsPath} has no never list to brief from`, "never-list-missing");
  return {
    preferences: preferences.trim(),
    // The line's list ends with its own period; the briefs add theirs (RISA-2315).
    neverList: never.replace(/\.+$/, ""),
    whatToAsk: section("planner", "What to ask", config, root).split("**Unattended**")[0].trim(),
    fixesRules: fixes.split("\n").slice(1).join("\n").trim(),
    // The slice rules, the project's additions merged in (RISA-2117): both reviews embed their sections.
    sliceRules: section("slice-rules", undefined, config, root),
  };
}
