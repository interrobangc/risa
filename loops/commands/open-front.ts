// What open-session.sh asks before it opens a session again: sessions' choice (sessions/open-choice.ts),
// handed what the backlog, planning and the dispatcher know of its topic, printed as one line of JSON.
//
//   node open-front.ts <worktree dir> [--carry-on]
//   node open-front.ts --main <name> <main checkout>   a backlog, recovery, inbox, tender or coordinator record
//
// Exits 2 on a bad call, 1 when nothing can be opened, its reason on stderr.
import "../config/config-or-exit.ts";
import { existsSync, readFileSync } from "node:fs";
import { readBacklog } from "../../backlog/door.ts";
import { orchestratorModel } from "../dispatch/lander-model.ts";
import { planFileIn, plannerModelFor, runsThrough } from "../planning/door.ts";
import { chooseFor, chooseMainFor } from "../sessions/door.ts";
import type { OpenFacts } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";

/** The facts of a topic's session the other areas have. */
export const openFacts: OpenFacts = {
  runsThrough: (dir, topic) => {
    const plan = planFileIn(dir, topic, "plan");
    return existsSync(plan) && runsThrough(readFileSync(plan, "utf8"));
  },
  plannerModel: plannerModelFor,
  row: (topic, main, { config, env }) =>
    readBacklog(config, main, { env })
      .topics()
      .find((r) => r.topic === topic) ?? null,
  orchestratorModel,
};

if (isMain(import.meta.url)) {
  const [dir, arg, main] = process.argv.slice(2);
  const onMain = dir === "--main";
  const carryOn = !onMain && arg === "--carry-on";
  if (!dir || (onMain && !(arg && main)) || (!onMain && arg && !carryOn)) {
    console.error("usage: open-session.ts <worktree dir> [--carry-on] | --main <name> <main checkout>");
    process.exit(2);
  }
  try {
    const choice = onMain
      ? chooseMainFor(arg as string, main as string)
      : chooseFor(dir, openFacts, undefined, undefined, { carryOn });
    console.log(JSON.stringify(choice));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
