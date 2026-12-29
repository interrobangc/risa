// The names each area declares beside its own code (RISA-4803): `loops/<area>/names.json`, a file of
// `{ "<list>": ["<name>", …] }`. A config checks a role's or a session kind's name against these, so
// the base holds none itself. Like settings.ts it only collects, and imports nothing of Risa's.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The agent program a role or a record that names none runs on. */
export const DEFAULT_PROGRAM = "claude";

/** The section of the `desk` skill that says how to move the auto memory: the notice and the old guide name it. */
export const GUIDE_SECTION = "Move the auto memory";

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

const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = namesIn(LOOPS);

/** The names of LIST; a list no area declares is a fault, not an empty one. */
export function namesOf(list: string): readonly string[] {
  const names = NAMES[list];
  if (!names) throw new Error(`names: no loops/<area>/names.json declares "${list}"`);
  return names;
}

/** Where each agent program is one file, `<id>.ts` (loops/providers/PAGE.md). */
export const PROGRAMS = join(LOOPS, "providers", "adapters");

let programs: readonly string[] | undefined;

/** The agent programs' ids, sorted: the names of the files directly in PROGRAMS, which no list repeats. */
export const programIds = (): readonly string[] =>
  (programs ??= readdirSync(PROGRAMS)
    .map((f: string) => /^([a-z][a-z0-9-]*)\.ts$/.exec(f)?.[1])
    .filter((id: string | undefined): id is string => id !== undefined)
    .sort());
