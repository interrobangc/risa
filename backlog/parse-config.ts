// The project config the backlog's parsers read (format.ts, registry.ts, the inbox modules):
// the id form, the PRDs heading and the two files' paths. The config this process starts with
// is read once as this loads, for the commands; a long-lived caller (the dispatcher's tick,
// tick-read.ts) runs its read inside withParseConfig, so a config change is seen at its next
// read. Import these names and use them as a function runs: a value worked out from one as a
// module loads (a pattern in a const) keeps the old config (RISA-4578).
import { backlogIds, commandName, loadConfigOrExit } from "../loops/config/config.ts";

type Config = NonNullable<ReturnType<typeof loadConfigOrExit>>["config"];

// A broken config is one line, named for the command that imported this (`backlog:` for the
// CLI), and exit 2 (this loads first, before any command).
export let config: Config = loadConfigOrExit(commandName("backlog")).config;
/** The id form (prefix and pattern). */
export let IDS = backlogIds(config);
/** The registry's heading in the backlog's preamble. */
export let SECTION: string = config.backlog.prdsHeading;
export let BACKLOG: string = config.paths.backlog;
export let ARCHIVE: string = config.paths.archive;

function use(next: Config): void {
  const ids = backlogIds(next); // throws on a bad prefix, before anything is set
  config = next;
  IDS = ids;
  SECTION = next.backlog.prdsHeading;
  BACKLOG = next.paths.backlog;
  ARCHIVE = next.paths.archive;
}

/** FN's result, the parsers on NEXT while it runs, then back. FN is synchronous: an await would leak NEXT to others. */
export function withParseConfig<T>(next: Config, fn: () => T): T {
  const before = config;
  use(next);
  try {
    return fn();
  } finally {
    use(before);
  }
}
