// The state tender's scan of each project's open questions (hub-ask-views-2, RISA-5543, RISA-5544): their
// order, urgency, reasons and push mark, by attention's own rule (rankedQuestions) over the facts `risa asks
// --relay` reads, for the hub's fleet_read.asks_ranked. A project it can't vouch for gives no fact, and the
// view's reader has no row to go by: so, unlike the command, a failed read here is never "none". A backlog
// still in git is read from the store's clone as last fetched; one not fetched lately can't be vouched for.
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
import {
  CAPTAIN_SESSION,
  HOLDERS,
  sessionFacts,
  sessionsDirOf,
  sittingElsewhere,
  whoIsLive,
} from "../sessions/door.ts";
import { processTable } from "../shared/processes.ts";
import type { ProcTable } from "../shared/processes.ts";
import { askersOf, relayFactsOf, relayTimes, sharedPromptAt, typedTo, withAway } from "./ask-facts.ts";

/** A project's fact: PROJECT is the asks' own name for it on the hub, the store's. */
export type RankedFact = { project: string; questions: RankedQuestion[] };

type Scan = Parameters<Scanners["ranked"]>[0];
/** PARSED: told of each backlog the scan parses (state-tender-try.ts counts them). */
type Watch = { parsed?: () => void };
type Config = ReturnType<typeof asksConfigOf>;
/** A project of the machine: KEY its name in the machine's facts, CONFIG its checkout's as read once for the scan. */
type Project = { key: string; main: string; dir: string; config: Config; store: string };

/** Whether ENV leaves the times that decide a push mark at their standards: a reader can't tell which a row was made on. */
const onStandardTimes = (env: Scan["env"]): boolean => {
  const [set, standard] = [relayTimes(env), relayTimes({})];
  return (["idleMin", "tenderMin", "coordinatorMin"] as const).every((key) => set[key] === standard[key]);
};

/** What a project's questions are ranked by, but for its sessions: its fact when none is open; null when no one can vouch for it. */
type Asked =
  | RankedFact
  | null
  | {
      project: string;
      main: string;
      open: Ask[];
      rows: Parameters<typeof rankedQuestions>[1]["rows"];
      /** When the user last typed to the main chat, in a project that shares it (sharedPromptAt), or to its own on another machine. */
      typed: string | null | undefined;
      /** The roles at work on other machines. */
      away: ReadonlySet<string>;
    };

/** A project's open questions, and the topics where there is one. */
async function askedOf(
  { main, dir, config, store: project }: Project,
  { env, call, log, parsed }: Pick<Scan, "env" | "call" | "log"> & Watch,
): Promise<Asked> {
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
  const { CLONE_FRESH_MS, openTopicsOn } = await import("../../backlog/door.ts");
  const rows = await openTopicsOn(config, main, hub, { env, warn: log, parsed });
  if (!rows)
    log(
      `not ranked, left out: its backlog's copy here wasn't fetched in the last ${CLONE_FRESH_MS / 60_000} minutes`,
    );
  if (!rows) return null;
  // A hub from before the seats has nobody elsewhere.
  const seats = await hub("seats.list", { project });
  const away = sittingElsewhere(seats?.ready === true ? seats.seats : [], env);
  const shared = await sharedPromptAt(main, { env, config, call: hub });
  const typed = shared === undefined && away.has(CAPTAIN_SESSION) ? await typedTo(project, hub) : shared;
  return { project, main, open, rows, typed, away };
}

/** ASKED's questions, ranked. TABLE: the process table, read after every project's questions were. */
function rankedOf(
  { project, main, open, rows, typed, away }: Exclude<Asked, RankedFact | null>,
  { machine, now, table }: Pick<Scan, "machine" | "now"> & { table: () => ProcTable },
): RankedFact {
  const names = [...new Set([...askersOf(open), ...HOLDERS])];
  // On its own clock, not the round's NOW: a process's start is told from its age, and the hub was waited for since.
  const facts = sessionFacts(sessionsDirOf(main), { names, strict: true, table });
  const live = withAway(whoIsLive(facts.seats), away);
  const there = { ...relayFactsOf(facts, live), ...(typed === undefined ? {} : { promptAt: typed }), rows };
  return { project, questions: rankedQuestions(open, there, now, { machine }) };
}

/** One `asks-ranked` fact, keyed by the project's name in the machine's facts, for each of CHECKOUTS it can vouch for. */
export async function rankScan({ checkouts, log, ...scan }: Scan & Watch) {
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
  const asked: { key: string; told: (line: string) => void; ask: Exclude<Asked, null> }[] = [];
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
      const ask = await askedOf(p, { ...scan, log: told });
      if (ask) asked.push({ key: p.key, told, ask });
    } catch (e) {
      told(leftOut(e));
    }
  }
  // One process table for them all, read once every question is: who waits on one began after it was asked (RISA-5652).
  let read: ProcTable | undefined;
  const table = () => (read ??= processTable());
  for (const { key, told, ask } of asked)
    try {
      const fact = "questions" in ask ? ask : rankedOf(ask, { ...scan, table });
      facts.push({ kind: "asks-ranked", key, fact });
    } catch (e) {
      told(leftOut(e));
    }
  return facts;
}
