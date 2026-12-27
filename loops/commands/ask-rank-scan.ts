// The state tender's scan of each project's open questions (hub-ask-views-2, RISA-5543, RISA-5544): their
// order, urgency, reasons and push mark, by attention's own rule (rankedQuestions) over the facts `risa asks
// --relay` reads, for the hub's fleet_read.asks_ranked. A project it can't vouch for gives no fact, and the
// view's reader then runs the command: so, unlike the command, a failed read here is never "none".
import {
  COORDINATOR_MIN,
  IDLE_MIN,
  TENDER_MIN,
  asksDirOf,
  asksProjectOf,
  awaitsAnswer,
  listStored,
  onHub,
  rankedQuestions,
} from "../attention/door.ts";
import type { Ask, RankedQuestion } from "../attention/door.ts";
import { CONFIG_NAME, configIn, loadConfig } from "../config/config.ts";
import type { Scanners } from "../fleet/door.ts";
import { HOLDERS, sessionFacts, sessionsDirOf } from "../sessions/door.ts";
import { minutesIn } from "../shared/minutes.ts";
import { join } from "node:path";
import { askersOf, relayFactsOf } from "./ask-facts.ts";

/** A project's fact: PROJECT is the asks' own name for it on the hub, the store's. */
export type RankedFact = { project: string; questions: RankedQuestion[] };

type Scan = Parameters<Scanners["ranked"]>[0];

/** The times that decide a push mark, with their standards: a reader can't tell which others a row was made on. */
const TIMES: [string, number][] = [
  ["RISA_ASK_IDLE_MIN", IDLE_MIN],
  ["RISA_TENDER_MIN", TENDER_MIN],
  ["RISA_COORDINATOR_MIN", COORDINATOR_MIN],
];

/** The open questions of the project whose main checkout is MAIN, ranked; null when no one can vouch for them. */
async function rankOf(
  main: string,
  { machine, now, env, call, log }: Omit<Scan, "repos">,
): Promise<RankedFact | null> {
  // Each project's own folders, whatever the tender's environment names (RISA_ASKS_DIR, RISA_SESSIONS_DIR).
  const dir = asksDirOf(main, {});
  const moved = onHub(dir);
  const project = asksProjectOf(dir, env);
  const hub = call as (op: string, args?: any) => Promise<any>;
  const listed = await listStored(dir, { env, hub, project });
  const open: Ask[] = listed.flatMap(({ ask, archived }) => (!archived && awaitsAnswer(ask) ? [ask] : []));
  if (!open.length) return { project, questions: [] };
  // The view reads a question's text from the hub, so one still in a file can't be shown.
  if (!moved || TIMES.some(([key, standard]) => minutesIn(env[key], standard) !== standard)) return null;
  // Loaded for an open question alone: the backlog is large, and most rounds have none.
  const { openTopicsOn } = await import("../../backlog/door.ts");
  const { config } = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env });
  const rows = await openTopicsOn(config, main, hub, { env, warn: log });
  if (!rows) return null;
  const names = [...new Set([...askersOf(open), ...HOLDERS])];
  // On its own clock, not the round's NOW: a process's start is told from its age, and the hub was waited for since.
  const facts = sessionFacts(sessionsDirOf(main), { names, strict: true });
  return { project, questions: rankedQuestions(open, { ...relayFactsOf(facts), rows }, now, { machine }) };
}

/** One `asks-ranked` fact, keyed by the project's name in the machine's facts, for each of REPOS it can vouch for. */
export const rankScan: Scanners["ranked"] = async ({ repos, log, ...scan }) => {
  const facts: { kind: string; key: string; fact: RankedFact }[] = [];
  for (const [key, main] of repos) {
    const say = (line: string) => log(`the questions of ${key} (${main}): ${line}`);
    try {
      const fact = await rankOf(main, { ...scan, log: say });
      if (fact) facts.push({ kind: "asks-ranked", key, fact });
    } catch (e) {
      say(`not ranked, left out: ${e instanceof Error ? e.message : e}`);
    }
  }
  return facts;
};
