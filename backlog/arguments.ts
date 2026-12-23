// A `risa backlog` command's words: its positional ones and its options, the items it names, and
// how a long list of hot files is cut in what it prints.
import type { BacklogRun } from "./backlog-context.ts";
import * as fmt from "./items.ts";

/** A command's `--` options, as parseArgs gives them. */
export type Opts = Record<string, string | true | undefined>;

/**
 * `prd list`'s hot files: a list past HOT_SHOWN + 1 shows its first HOT_SHOWN and a count of
 * the rest (RISA-1999); `prd show` prints it whole.
 */
export const HOT_SHOWN = 3;
export const hotText = (hot: string[]): string =>
  !hot.length
    ? "—"
    : hot.length <= HOT_SHOWN + 1
      ? hot.join(", ")
      : `${hot.slice(0, HOT_SHOWN).join(", ")} +${hot.length - HOT_SHOWN} more (prd show)`;

/** The flags that take no value. */
const FLAGS = [
  "all",
  "anyway",
  "archived",
  "force",
  "no-fetch",
  "fetch",
  "json",
  "fix",
  "first",
  "last",
  "keep",
  "drop",
  "new",
  "push",
  "dry-run",
  "tell",
  "refreeze",
  "pending",
  "quiet",
  "notes",
  "undo",
  "items",
  "digest",
];

/** A command's words: its positional ones, and its `--` options (a flag true, any other its value). */
export function parseArgs(argv: string[]): {
  pos: string[];
  opts: Record<string, string | true | undefined>;
} {
  const pos: string[] = [];
  const opts: Record<string, string | true | undefined> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const flag = FLAGS.includes(key);
      opts[key] = flag ? true : argv[++i];
      if (!flag && opts[key] === undefined) throw new fmt.BacklogError(`${a} needs a value`);
    } else pos.push(a);
  }
  return { pos, opts };
}

/** The items a command names (each once, normalised); none named: which item? */
export const ids = (run: BacklogRun, pos: string[]): string[] => {
  if (!pos.length) throw new fmt.BacklogError(`which item? (${run.form.ids.prefix}n)`);
  return [...new Set(pos.map((id) => fmt.normId(run.form, id)))];
};
