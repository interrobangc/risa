// The state tender's scan of each project's open questions (hub-ask-views-2, RISA-5543, RISA-5544): their
// order, urgency, reasons and push mark, by attention's own rule (rankedQuestions) over the facts `risa asks
// --relay` reads, for the hub's fleet_read.asks_ranked. A project it can't vouch for gives no fact, and the
// view's reader then runs the command: so, unlike the command, a failed read here is never "none".
import {
  asksConfigOf,
  asksDirOf,
  awaitsAnswer,
  listStored,
  onHub,
  rankedQuestions,
} from "../attention/door.ts";
import type { Ask, RankedQuestion } from "../attention/door.ts";
import { storeNameOf } from "../config/config.ts";
import type { Scanners } from "../fleet/door.ts";
import { HOLDERS, sessionFacts, sessionsDirOf } from "../sessions/door.ts";
import { processTable } from "../shared/processes.ts";
import type { ProcTable } from "../shared/processes.ts";
import { askersOf, relayFactsOf, relayTimes } from "./ask-facts.ts";

/** A project's fact: PROJECT is the asks' own name for it on the hub, the store's. */
export type RankedFact = { project: string; questions: RankedQuestion[] };

type Scan = Parameters<Scanners["ranked"]>[0];
type Config = ReturnType<typeof asksConfigOf>;
/** A project of the machine: KEY its name in the machine's facts, CONFIG its checkout's as read once for the scan. */
type Project = { key: string; main: string; dir: string; config: Config; store: string };

/** Whether ENV leaves the times that decide a push mark at their standards: a reader can't tell which a row was made on. */
const onStandardTimes = (env: Scan["env"]): boolean => {
  const [set, standard] = [relayTimes(env), relayTimes({})];
  return (["idleMin", "tenderMin", "coordinatorMin"] as const).every((key) => set[key] === standard[key]);
};

/** The open questions of a project, ranked; null when no one can vouch for them. */
async function rankOf(
  { main, dir, config, store: project }: Project,
  { machine, now, env, call, log, table }: Omit<Scan, "checkouts"> & { table: () => ProcTable },
): Promise<RankedFact | null> {
  const moved = onHub(dir);
  const hub = call as (op: string, args?: any) => Promise<any>;
  const listed = await listStored(dir, { env, hub, project });
  const isOpen = ({ ask, archived }: { ask: Ask; archived: boolean }) => !archived && awaitsAnswer(ask);
  const open: Ask[] = listed.filter(isOpen).map(({ ask }) => ask);
  // The view reads a question's text from the hub, so one still in a file here can't be shown.
  if (!moved && open.length) return null;
  // Nor may this machine say "none" over questions another one, moved already, filed on the hub.
  if (!moved && (await hub("asks.list", { project, archived: false })).some(isOpen)) return null;
  if (!open.length) return { project, questions: [] };
  if (!onStandardTimes(env)) return null;
  // Loaded for an open question alone: the backlog is large, and most rounds have none.
  const { openTopicsOn } = await import("../../backlog/door.ts");
  const rows = await openTopicsOn(config, main, hub, { env, warn: log });
  if (!rows) return null;
  const names = [...new Set([...askersOf(open), ...HOLDERS])];
  // On its own clock, not the round's NOW: a process's start is told from its age, and the hub was waited for since.
  const facts = sessionFacts(sessionsDirOf(main), { names, strict: true, table });
  return { project, questions: rankedQuestions(open, { ...relayFactsOf(facts), rows }, now, { machine }) };
}

/** One `asks-ranked` fact, keyed by the project's name in the machine's facts, for each of CHECKOUTS it can vouch for. */
export const rankScan: Scanners["ranked"] = async ({ checkouts, log, ...scan }) => {
  const facts: { kind: string; key: string; fact: RankedFact }[] = [];
  const say = (key: string, main: string) => (line: string) =>
    log(`the questions of ${key} (${main}): ${line}`);
  const leftOut = (e: unknown) => `not ranked, left out: ${e instanceof Error ? e.message : e}`;
  const projects: Project[] = [];
  for (const [key, main] of checkouts)
    try {
      // Each project's own folder, whatever the tender's environment names (RISA_ASKS_DIR).
      const dir = asksDirOf(main, {});
      const config = asksConfigOf(dir, scan.env);
      projects.push({ key, main, dir, config, store: storeNameOf(config) });
    } catch (e) {
      say(key, main)(leftOut(e));
    }
  // One process table for them all (RISA-5652).
  let read: ProcTable | undefined;
  const table = () => (read ??= processTable());
  for (const p of projects) {
    const told = say(p.key, p.main);
    // Two checkouts of one store have sessions of their own, so two answers, and a reader takes one row a machine;
    // two of one key would be one fact.
    const twin = projects.find((o) => o !== p && (o.store === p.store || o.key === p.key));
    if (twin) {
      told(leftOut(`${twin.main} is a checkout of the same project`));
      continue;
    }
    try {
      const fact = await rankOf(p, { ...scan, log: told, table });
      if (fact) facts.push({ kind: "asks-ranked", key: p.key, fact });
    } catch (e) {
      told(leftOut(e));
    }
  }
  return facts;
};
