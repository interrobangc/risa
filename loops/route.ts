// route.ts: the lookup over the route table (routes.ts, RISA-1902). The pure part finds a
// word's entry (by name or other spelling), the nearest command to an unknown word, and
// an entry's one-line record: its fields separated by the unit separator (0x1f), which
// bash's `IFS=$'\x1f' read -r` splits keeping an empty field, the values inside a field by
// a comma. The record is read, never evaluated.
//
// Run as a command:
//   node loops/route.ts <word>   prints the word's record, exit 0; an unknown word prints
//                                one line on stderr naming the nearest command, exit 3;
//                                no word: usage, exit 2
import { isMain } from "./is-main.mjs";
import { routes } from "./routes.ts";
import type { Default, Route } from "./routes.ts";

/** The record's field separator: the unit separator. */
export const FIELD = "\x1f";

/** The separator of the values inside one field. */
export const VALUE = ",";

/** The record's fields, in order: the names `prd.sh` reads them into. */
export const RECORD_FIELDS = [
  "name",
  "spellings",
  "kind",
  "context",
  "file",
  "runner",
  "defaults",
  "passWord",
  "words",
  "main",
  "help",
  "gone",
  "notices",
  "config",
] as const;

/** The farthest an unknown word may be from a command for `nearest` to name it. */
export const NEAREST_MAX = 2;

/** The entry for WORD, by name or other spelling, from TABLE. */
export function findRoute(word: string, table: Route[] = routes): Route | undefined {
  return table.find((r) => r.name === word || r.spellings.includes(word));
}

/**
 * The edit distance from A to B: insertions, deletions, substitutions and swaps of two
 * neighbours (`dco` is one from `doc`).
 */
function distance(a: string, b: string): number {
  const d: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    d[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      if (i === 0) {
        d[i][j] = j;
        continue;
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * The command nearest to WORD (its name, though a spelling may be the nearer), or
 * undefined when none is within NEAREST_MAX; a tie goes to the table's first.
 */
export function nearest(word: string, table: Route[] = routes): string | undefined {
  let best: string | undefined;
  let bestDistance = NEAREST_MAX + 1;
  for (const r of table)
    for (const w of [r.name, ...r.spellings]) {
      const n = distance(word, w);
      if (n < bestDistance) {
        best = r.name;
        bestDistance = n;
      }
    }
  return best;
}

/** The value as it goes into a record; throws on a separator or a newline in it. */
function value(route: Route, field: string, v: string): string {
  if (/[\x1f,\n]/.test(v))
    throw new Error(`route ${route.name}: ${field} value ${JSON.stringify(v)} holds a separator or newline`);
  return v;
}

/** ROUTE's one-line record (no newline), its fields in RECORD_FIELDS order. */
export function recordOf(route: Route): string {
  const one = (field: string, v: string) => value(route, field, v);
  const list = (field: string, vs: string[]) => vs.map((v) => one(field, v)).join(VALUE);
  const flag = (b: boolean) => (b ? "1" : "");
  const fields: Record<(typeof RECORD_FIELDS)[number], string> = {
    name: one("name", route.name),
    spellings: list("spellings", route.spellings),
    kind: one("kind", route.kind),
    context: one("context", route.context),
    file: one("file", route.file),
    runner: one("runner", route.runner),
    defaults: list(
      "defaults",
      route.defaults.map((d) => `${d.name}=${d.dir}`),
    ),
    passWord: flag(route.passWord),
    words: list("words", route.words),
    main: one("main", route.main),
    help: one("help", route.help),
    gone: flag(route.gone),
    notices: flag(route.notices),
    config: flag(route.config),
  };
  return RECORD_FIELDS.map((f) => fields[f]).join(FIELD);
}

/** The route a record line gives back (a trailing newline ignored); throws on a wrong field count. */
export function parseRecord(line: string): Route {
  const parts = line.replace(/\n$/, "").split(FIELD);
  if (parts.length !== RECORD_FIELDS.length)
    throw new Error(`route record: ${parts.length} fields, not ${RECORD_FIELDS.length}`);
  const f = Object.fromEntries(RECORD_FIELDS.map((name, i) => [name, parts[i]])) as Record<
    (typeof RECORD_FIELDS)[number],
    string
  >;
  const list = (v: string) => (v === "" ? [] : v.split(VALUE));
  const defaults: Default[] = list(f.defaults).map((d) => {
    const at = d.indexOf("=");
    return { name: d.slice(0, at), dir: d.slice(at + 1) };
  });
  return {
    name: f.name,
    spellings: list(f.spellings),
    kind: f.kind as Route["kind"],
    context: f.context,
    file: f.file,
    runner: f.runner as Route["runner"],
    defaults,
    passWord: f.passWord === "1",
    words: list(f.words),
    main: f.main as Route["main"],
    help: f.help as Route["help"],
    gone: f.gone === "1",
    notices: f.notices === "1",
    config: f.config === "1",
  };
}

/** The one line for an unknown WORD. */
export function unknownLine(word: string, table: Route[] = routes): string {
  const near = nearest(word, table);
  return `risa: unknown command '${word}'${near ? ` (nearest: ${near})` : ""}; risa help lists them`;
}

if (isMain(import.meta.url)) {
  const word = process.argv[2];
  if (word === undefined || process.argv.length > 3) {
    process.stderr.write("usage: node loops/route.ts <word>\n");
    process.exit(2);
  }
  const route = findRoute(word);
  if (!route) {
    process.stderr.write(`${unknownLine(word)}\n`);
    process.exit(3);
  }
  process.stdout.write(`${recordOf(route)}\n`);
}
