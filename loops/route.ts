// route.ts: the lookup over the route table (routes.ts, RISA-1902). The pure part finds a
// word's entry (by name or other spelling), the nearest command to an unknown word, and
// an entry's one-line record: its fields separated by the unit separator (0x1f), which
// bash's `IFS=$'\x1f' read -r` splits keeping an empty field, the values inside a field by
// a comma. The record is read, never evaluated.
//
// It also decides "is this line asking for help" (helpAsked), for this lookup and the
// front door's help gate alike: a directly-run (front) command whose help comes from the
// help text, asked for help, gets its record as a pass entry, so bin/risa sends the line
// to the front door (prd.sh --route, then cli.ts), whose gate prints the help.
//
// Run as a command:
//   node loops/route.ts <word> [<argument>…]
//                                prints the word's record (lookup), exit 0; an unknown word
//                                prints one line on stderr naming the nearest command,
//                                exit 3; no word: usage, exit 2
//   node loops/route.ts --start <word> [<argument>…]
//                                bin/risa's: the pin first (startLookup), then the lookup,
//                                its record followed by a line with Node's major version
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

/**
 * The commands whose help comes from the help text that read `-h` as a flag of their own
 * past their first argument: there `-h` asks for help only as the first argument. None
 * does today (each parser that reads `-h` reads it as help).
 */
export const OWN_DASH_H: string[] = [];

/**
 * Whether the line `risa <ROUTE's word> REST…` asks for help the help text gives: ROUTE's
 * help comes from the text and `--help` or `-h` stands among REST before any `--` (`-h`
 * only first for a command in OWN_DASH_H). A command keeping its own help is never asked
 * here: it is passed `--help` as it always was. The one predicate the lookup and the front
 * door's gate both use.
 */
export function helpAsked(route: Route, rest: string[]): boolean {
  if (route.help !== "lines") return false;
  const end = rest.indexOf("--");
  const before = end === -1 ? rest : rest.slice(0, end);
  return before.some(
    (a, i) => a === "--help" || (a === "-h" && (i === 0 || !OWN_DASH_H.includes(route.name))),
  );
}

/**
 * The entry the line `risa WORD REST…` takes, from TABLE, or undefined for an unknown word:
 * WORD's entry, except that a front entry asked for help (helpAsked) comes back as a pass
 * entry, so bin/risa hands the line to the front door and its help gate, starting nothing.
 */
export function lookup(word: string, rest: string[], table: Route[] = routes): Route | undefined {
  const route = findRoute(word, table);
  if (route?.kind === "front" && helpAsked(route, rest)) return { ...route, kind: "pass" };
  return route;
}

/** The value as it goes into a record; throws on a separator or a newline in it. */
function value(route: Route, field: string, v: string): string {
  if (v.includes("\x1f") || /[,\n]/.test(v))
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

/** The exit code of `--start` when the pin names another release to run (its folder on stdout). */
export const PIN_RUN = 4;

/**
 * bin/risa's start (RISA-2585): the pin (pin.mjs's pinTarget) and the lookup in this one
 * process, where they were two Node starts. The pin goes first, as it did: another release
 * to run prints its folder, exit PIN_RUN; a missing pinned release prints the refusal on
 * stderr, exit 2; any other failure of the pin (pin.mjs gone or broken) fails open, to the
 * lookup, with one stderr line naming it. Then the lookup as without `--start`, with a second line: this Node's major
 * version, so bin/risa starts the front door itself when it is 24 or newer, with no
 * `node -v` of its own and no prd.sh in between.
 */
async function startLookup(word: string, rest: string[]): Promise<void> {
  try {
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { pinTarget } = await import("./pin.mjs");
    const t = pinTarget({ toolRoot: join(dirname(fileURLToPath(import.meta.url)), ".."), command: word });
    if (t.kind === "run") {
      process.stdout.write(`${t.root}\n`);
      process.exit(PIN_RUN);
    }
    if (t.kind === "missing") {
      process.stderr.write(`${t.line}\n`);
      process.exit(2);
    }
  } catch (e) {
    // Fails open: no pin followed, said in one line (bin/risa prints it).
    const why = (e instanceof Error ? e.message : String(e)).split("\n")[0];
    process.stderr.write(`risa: the pin check failed (${why}): running this release\n`);
  }
  const route = lookup(word, rest);
  if (!route) {
    process.stderr.write(`${unknownLine(word)}\n`);
    process.exit(3);
  }
  process.stdout.write(`${recordOf(route)}\n${process.versions.node.split(".")[0]}\n`);
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const start = argv[0] === "--start";
  const [word, ...rest] = start ? argv.slice(1) : argv;
  if (word === undefined) {
    process.stderr.write("usage: node loops/route.ts [--start] <word> [<argument>…]\n");
    process.exit(2);
  }
  if (start) await startLookup(word, rest);
  else {
    const route = lookup(word, rest);
    if (!route) {
      process.stderr.write(`${unknownLine(word)}\n`);
      process.exit(3);
    }
    process.stdout.write(`${recordOf(route)}\n`);
  }
}
