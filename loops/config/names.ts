// The names each area declares beside its own code (RISA-4803): `loops/<area>/names.json`, a file of
// `{ "<list>": ["<name>", …] }`. A config checks a role's or a session kind's name against these, so
// the base holds none itself. Like settings.ts it only collects, and imports nothing of Risa's.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The lists declared in the folders of LOOPS, by their names; a list two areas declare is theirs joined. */
export function namesIn(loops: string): Record<string, readonly string[]> {
  const lists: Record<string, string[]> = {};
  for (const area of readdirSync(loops)) {
    const file = join(loops, area, "names.json");
    if (!existsSync(file)) continue;
    for (const [list, names] of Object.entries<string[]>(JSON.parse(readFileSync(file, "utf8"))))
      lists[list] = [...(lists[list] ?? []), ...names];
  }
  return lists;
}

const NAMES = namesIn(join(dirname(fileURLToPath(import.meta.url)), ".."));

/** The names of LIST; a list no area declares is a fault, not an empty one. */
export function namesOf(list: string): readonly string[] {
  const names = NAMES[list];
  if (!names) throw new Error(`names: no loops/<area>/names.json declares "${list}"`);
  return names;
}
