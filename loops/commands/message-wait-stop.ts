// `risa messages --stop [--orphans]`, which the messages command runs in a process of its own, and a
// session's close with `--owner <pid>`. The stop is messaging's (stopFromHere); this hands it the
// reader of a session's record.
//
//   node message-wait-stop.ts [--orphans | --owner <pid>]
import { pidOf, stopFromHere } from "../messaging/door.ts";
import { readRecord } from "../sessions/sessions.ts";
import { isMain } from "../shared/is-main.mjs";

/** NAME's record in PROJECT, null when it has none or NAME can't name one. */
export const recordOf = (project: string, name: string): { ended?: string } | null => {
  try {
    return readRecord(project, name);
  } catch {
    // fallback: a name no record can carry: no record
    return null;
  }
};

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--owner");
  const owner = at >= 0 ? pidOf(argv[at + 1]) : null;
  const rest = at >= 0 ? argv.filter((_: string, i: number) => i !== at && i !== at + 1) : argv;
  if ((at >= 0 && (owner === null || rest.length)) || rest.some((a: string) => a !== "--orphans")) {
    console.error("usage: message-wait-stop.ts [--orphans | --owner <pid>]");
    process.exit(2);
  }
  process.exitCode = stopFromHere({ orphans: rest.includes("--orphans"), owner }, recordOf);
}
