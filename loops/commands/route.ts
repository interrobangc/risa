// route.ts: the lookup over the route table (routes.ts, RISA-1902). The pure part finds a
// word's entry (by name or other spelling), the nearest command to an unknown word, and
// an entry's one-line record: its fields separated by the unit separator (0x1f), which
// bash's `IFS=$'\x1f' read -r` splits keeping an empty field, the values inside a field by
// a comma. The record is read, never evaluated.
//
// It also decides "is this line asking for help" (helpAsked), for this lookup and the
// front door's help gate alike: a directly-run (front) command whose help comes from the
// help text, asked for help, gets its record as a pass entry, so bin/risa sends the line
// to the front door (prd.sh --route, then ./cli.ts), whose gate prints the help.
//
// Run as a command:
//   node loops/commands/route.ts <word> [<argument>…]
//                                prints the word's record (lookup), exit 0; an unknown word
//                                prints one line on stderr naming the nearest command,
//                                exit 3; no word: usage, exit 2
import { isMain } from "../shared/is-main.mjs";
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

/**
 * A pass entry's variable defaults into ENV, as the start sets them: each unset (or empty) one
 * becomes `<loops>/<dir>`.
 */
export function setDefaults(
  defaults: Default[],
  env: Record<string, string | undefined>,
  loops: string,
): void {
  for (const d of defaults) if (!env[d.name]) env[d.name] = `${loops}/${d.dir}`;
}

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

/** A regular expression's text for S, every special character escaped. */
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The front door's process line: `node <root>/loops/commands/cli.ts [--route <record>] <word> …`,
 * or the fast start's, whose process line stays the launch's (RISA-4449):
 * `node <root>/loops/commands/launch.ts --exec [--no-pin] <word> …`.
 */
const FRONT_DOOR =
  /^\S*node\s+\S*\/loops\/commands\/(?:cli\.ts(?:\s+--route\s+\S+)?|launch\.ts\s+--exec(?:\s+--no-pin)?)\s+(\S+)(.*)$/;

/** bash running `bin/risa` before its exec: `[bash ]<path>/bin/risa <word> …`. */
const BIN_RISA = /^(?:\S*\bbash\s+)?(?:\S*\/)?(?:bin\/)?risa\s+(\S+)(.*)$/;

/** Where an older release has a route's file: a process of its still runs that. */
const FORMER: Record<string, string> = {
  "loops/commands/bye-front.ts": "loops/sessions/bye.ts",
  "loops/commands/card.ts": "loops/asks/card.ts",
  "loops/commands/lander-front.ts": "loops/dispatch/lander.ts",
  "loops/commands/message-front.ts": "loops/asks/message.ts",
  "loops/commands/report.ts": "loops/asks/report.ts",
  "loops/commands/session-front.ts": "loops/sessions/session-requests.ts",
};

/**
 * The `risa` command a process LINE runs, as `"<name> <rest>"` (trimmed), else null: the front
 * door (its word through findRoute to the route's name, an unknown word kept as typed), a
 * front or pass route's own file run by Node (its first argument when that is a spelling of a
 * route with that file, else the route's name put first), or bin/risa before its exec. Pure.
 */
export function commandLineArgs(line: string, table: Route[] = routes): string | null {
  const text = (line ?? "").trim();
  const join = (name: string, rest: string) => `${name} ${rest.trim()}`.trim();
  const door = FRONT_DOOR.exec(text);
  if (door) return join(findRoute(door[1], table)?.name ?? door[1], door[2]);
  const files = [...new Set(table.filter((r) => r.kind === "front" || r.kind === "pass").map((r) => r.file))];
  for (const file of files) {
    // A `.ts` route file matches its `.mjs` twin too: an older release's processes run that.
    const path = [file, FORMER[file]]
      .filter((f) => f !== undefined)
      .map((f) => (f.endsWith(".ts") ? `${escaped(f.slice(0, -3))}\\.(?:mjs|ts)` : escaped(f)))
      .join("|");
    const m = new RegExp(`^\\S*node\\s+\\S*/(${path})(?=\\s|$)(.*)$`).exec(text);
    if (!m) continue;
    const own = table.filter((r) => (r.kind === "front" || r.kind === "pass") && r.file === file);
    const rest = m[2].trim();
    const first = rest.split(/\s+/)[0];
    return own.some((r) => r.name === first || r.spellings.includes(first)) ? rest : join(own[0].name, rest);
  }
  const bin = BIN_RISA.exec(text);
  return bin ? join(findRoute(bin[1], table)?.name ?? bin[1], bin[2]) : null;
}

/** The one line for an unknown WORD. */
export function unknownLine(word: string, table: Route[] = routes): string {
  const near = nearest(word, table);
  return `risa: unknown command '${word}'${near ? ` (nearest: ${near})` : ""}; risa help lists them`;
}

if (isMain(import.meta.url)) {
  const [word, ...rest] = process.argv.slice(2);
  if (word === undefined) {
    process.stderr.write("usage: node loops/commands/route.ts <word> [<argument>…]\n");
    process.exit(2);
  }
  const route = lookup(word, rest);
  if (!route) {
    process.stderr.write(`${unknownLine(word)}\n`);
    process.exit(3);
  }
  process.stdout.write(`${recordOf(route!)}\n`);
}
