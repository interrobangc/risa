// The settings each area declares beside its own code (RISA-4773): `loops/<area>/settings.json`, a
// file of `{ "<key>": { "type", "default", "machine" } }`, each key read as `<area>.<key>`. This
// module only collects them: config.ts adds them to the project's shape and machine.ts takes those a
// machine may set; setting.ts gives a value. It imports nothing of Risa's: config.ts reads it as it loads.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** A setting: its key, the type config.ts checks a value by, its default, and whether a machine may set it. */
export type Setting = { key: string; type: string; default: number; machine: boolean };

type Folder = { name: string; isDirectory: () => boolean };

/** The settings declared in the folders of LOOPS. */
export function declaredIn(loops: string): Setting[] {
  return readdirSync(loops, { withFileTypes: true })
    .filter((e: Folder) => e.isDirectory() && existsSync(join(loops, e.name, "settings.json")))
    .flatMap((e: Folder) => {
      const file: Record<string, Omit<Setting, "key">> = JSON.parse(
        readFileSync(join(loops, e.name, "settings.json"), "utf8"),
      );
      return Object.entries(file).map(([key, s]) => ({ ...s, key: `${e.name}.${key}` }));
    });
}

export const SETTINGS = declaredIn(join(dirname(fileURLToPath(import.meta.url)), ".."));

/** The areas that declare settings: each a group of keys in a config. */
export const SETTING_GROUPS = [...new Set(SETTINGS.map((s) => s.key.split(".")[0] as string))];

/** How many letters to add, drop or change to make A into B. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The setting of KEY's area whose key is nearest to it, for a refusal to name; undefined in an area with none. */
export const nearestSetting = (key: string): string | undefined =>
  SETTINGS.map((s) => s.key)
    .filter((k) => k.split(".")[0] === key.split(".")[0])
    .sort((a, b) => distance(key, a) - distance(key, b))[0];
