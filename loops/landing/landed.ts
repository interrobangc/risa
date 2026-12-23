// What landed, on the command line, and the flags that mark a topic done. The facts are cut out of here
// (RISA-5042): trunk-facts.ts, landed-slices.ts and landed-items.ts.
//
//   - doneFlags(rows, topic): the flags rm and land write to mark TOPIC done
//     (its flags plus done, less hold and replan: done wins), or why they write none: no row, a
//     standing topic, or already done. (sessions/rotate.ts re-exports both.)
//
// CLI:
//   node landed.ts tail <repo> <branch> <trunk> <topic>
//       → one line: <kind> <landing sha or -> <commits past it>
//   node landed.ts slices-left <plan file> [<repo> <branch> <trunk>]   the
//       slices left, one line, space-separated (empty: none); exit 2 when there
//       is no table to read (with the branch: and no landing of it brought code,
//       planLeft). A plan file of - reads stdin.
//   node landed.ts done-flags <topic>        stdin: `backlog prd list
//       --json`; prints the flags to set (exit 0), or why not (exit 1)
//   node landed.ts items-left        stdin: the items' JSON; prints the ids
//                                      left (exit 1), or nothing (exit 0)
//   node landed.ts work-left         stdin: the items' JSON; prints the ids of
//                                      work left with no slice left, blocked,
//                                      triaged and in-progress ones left out
//                                      (exit 1), or nothing (exit 0)
import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { slicesLeft } from "../planning/door.ts";
import {
  type Item,
  type RegistryRow,
  blockedOf,
  inProgressOf,
  itemsLeft,
  triagedOf,
  workItemsLeft,
} from "./landed-items.ts";
import { planLeft, tailOf } from "./landed-slices.ts";

// For bye.ts and builder-default.ts in sessions, until rewrite-sessions-12's Part 5.
export { holdsCode, tailOf } from "./landed-slices.ts";

/** The flags to mark TOPIC done, from ROWS, the registry (`list --json`), or why none. */
export function doneFlags(rows: RegistryRow[], topic: string): { flags: string[] } | { skip: string } {
  const row = rows.find((r) => r.topic === topic);
  if (!row) return { skip: `the PRD table has no row ${topic}` };
  if (row.flags.includes("standing")) return { skip: `${topic} is standing: it never finishes` };
  if (row.flags.includes("done")) return { skip: `${topic} is already done` };
  return { flags: [...row.flags.filter((f) => f !== "hold" && f !== "replan"), "done"] };
}

if (isMain(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "tail" && args.length === 4) {
    const [repo, branch, trunk, topic] = args as [string, string, string, string];
    const t = tailOf(repo, branch, trunk, topic);
    console.log(`${t.kind} ${t.landing ?? "-"} ${t.commits}`);
  } else if (cmd === "slices-left") {
    let text = "";
    try {
      text = readFileSync(args[0] === "-" ? 0 : (args[0] ?? ""), "utf8");
    } catch (e) {
      // fallback: no plan: no table
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT") console.error(`landed: couldn't read the plan: ${message}`);
    }
    const [repo, branch, trunk] = args.slice(1);
    const left = repo && branch && trunk ? planLeft(repo, branch, trunk, text) : slicesLeft(text);
    if (!left) process.exit(2);
    else console.log(left.join(" "));
  } else if (cmd === "done-flags") {
    const d = doneFlags(JSON.parse(readFileSync(0, "utf8")) as RegistryRow[], args[0] ?? "");
    if ("skip" in d) {
      console.log(d.skip);
      process.exit(1);
    } else console.log(d.flags.join(","));
  } else if (cmd === "items-left") {
    const left = itemsLeft(JSON.parse(readFileSync(0, "utf8")) as Item[]);
    if (left.length) {
      console.log(left.join(", "));
      process.exit(1);
    }
  } else if (cmd === "work-left") {
    const items: Item[] = JSON.parse(readFileSync(0, "utf8"));
    const left = workItemsLeft(itemsLeft(items), inProgressOf(items), [], blockedOf(items), triagedOf(items));
    if (left.length) {
      console.log(left.join(", "));
      process.exit(1);
    }
  } else {
    console.error(
      "usage: landed.ts tail <repo> <branch> <trunk> <topic> | slices-left <plan> [<repo> <branch> <trunk>] | done-flags <topic> | items-left | work-left",
    );
    process.exit(2);
  }
}
