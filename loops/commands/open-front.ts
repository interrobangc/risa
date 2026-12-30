// What open-session.sh asks before it opens a session again: sessions' choice (sessions/open-choice.ts),
// handed what the backlog, planning and the dispatcher know of its topic, printed as one line of JSON.
//
//   node open-front.ts <worktree dir> [--carry-on] [--model <m>]
//   node open-front.ts --main <name> <main checkout> [--model <m>]   a backlog, recovery, inbox, tender or coordinator record
//
// Exits 2 on a bad call, 1 when nothing can be opened, its reason on stderr.
import "./open-config.ts";
import { existsSync, readFileSync } from "node:fs";
import { planFileIn, runsThrough } from "../planning/door.ts";
import { chooseFor, chooseMainFor } from "../sessions/door.ts";
import type { OpenFacts } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { rowFacts } from "./start-facts.ts";

/** The facts of a topic's session the other areas have. */
export const openFacts: OpenFacts = {
  runsThrough: (dir, topic) => {
    const plan = planFileIn(dir, topic, "plan");
    return existsSync(plan) && runsThrough(readFileSync(plan, "utf8"));
  },
  rowFacts: (ask) => rowFacts(ask),
};

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--model");
  const asked = at < 0 ? null : (args.splice(at, 2)[1] ?? "");
  const [dir, arg, main] = args;
  const onMain = dir === "--main";
  const carryOn = !onMain && arg === "--carry-on";
  if (!dir || asked === "" || (onMain && !(arg && main)) || (!onMain && arg && !carryOn)) {
    console.error(
      "usage: open-session.ts <worktree dir> [--carry-on] [--model <m>] | --main <name> <main checkout> [--model <m>]",
    );
    process.exit(2);
  }
  try {
    const choice = onMain
      ? chooseMainFor(arg as string, main as string, undefined, { asked })
      : chooseFor(dir, openFacts, undefined, undefined, { carryOn, asked });
    console.log(JSON.stringify(choice));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
