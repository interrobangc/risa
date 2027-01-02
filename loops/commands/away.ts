// `risa away`: away mode, the fleet's one switch (sessions' away.ts keeps it). While it is on, the user is
// away: cards wait or go to the session named, and the coordinator keeps the lanes going.
//
//   node away.ts --main <main checkout> [--json]     whether it is on, since when, who set it, what happens to cards
//   node away.ts --main <main> on [--why "<words>"] [--cards [<project>/]<session>]
//   node away.ts --main <main> off
//   node away.ts --main <main> --console             the user's tap in risa-console: a signed request on stdin
//
// `on` while on replaces the row and keeps its start. Cards wait for the user unless --cards names the session that
// accepts them: that one is sent every open card, and warned of when no machine has it live. Once it is on, the
// sessions already stopped on an open question dialog are listed, as the guard can't close one, and so is each
// machine that couldn't be asked: every machine is waited for, up to WAIT_SEC, until it has looked since the switch. Only a coordinator, a main backlog session, the inbox and the user's own terminal turn it on or off.
//
// --console asks for no session: the signature is what lets it (messaging's readAwayRequest). It prints one JSON object,
// { changed, reason, state, untold }: whether it changed, why not ("same", "newer"), the state after, and which live
// sessions couldn't be told (away-tell.ts). Refused, or with no hub to ask, it exits 1 with one line on stderr alone.
// It never goes by this machine's copy, which may be of an older state, and waits for no machine.
import { readFileSync, realpathSync } from "node:fs";
import { awaitsAnswer } from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { machineName } from "../config/machine-name.ts";
import { machinesNow, tenderScanSec } from "../fleet/door.ts";
import { MessageError, readAwayRequest, readConsoleKey } from "../messaging/door.ts";
import {
  awayNow,
  byHere,
  callingSession,
  consoleFlip,
  mayFlip,
  nextAway,
  refreshAway,
  setAway,
} from "../sessions/door.ts";
import type { AwayMode, AwayRead, ProjectSession } from "../sessions/door.ts";
import { COORDINATOR_KIND } from "../shared/dispatch-names.ts";
import { isMain } from "../shared/is-main.mjs";
import { mainOrHere } from "../shared/checkout.ts";
import { isSessionName } from "../shared/session-name.ts";
import { span } from "../shared/span.ts";
import { byText } from "../shared/written-by.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { askHub, defaultHub, unserved } from "../store/live-backend.ts";
import { projectOf } from "./away-answer.ts";
import { tellFlip, wordsOf } from "./away-tell.ts";
import { mailCard, senderFrom } from "./card-mail.ts";
import type { SendTo } from "./card-mail.ts";
import { viewStore } from "./fleet-args.ts";

type HubCall = (op: string, args?: any) => any;
const USAGE = `usage: ${toolCmd.prd} away [--json] | away on [--why "<words>"] [--cards [<project>/]<session>] | away off | away --console (a signed request on stdin)`;

/** A refusal: exit 1 with its reason. */
class Refusal extends Error {}
/** Arguments that make no sense: exit 2. */
class Usage extends Error {}

/** What happens to cards by ROW. */
const cardsText = ({ cards }: AwayMode) =>
  cards ? `cards go to ${cards.project}/${cards.session}, which may accept them` : "cards wait for the user";

/** The view's text. */
export function awayText({ row, unread }: AwayRead, now = Date.now()): string {
  const from = unread ? ` (the hub couldn't be read, ${unread}: this is what this machine saw last)` : "";
  if (!row?.on) return `Away mode is off${from}.`;
  const why = row.why ? `, "${row.why}"` : "";
  return [
    `Away mode is on${from}, since ${row.since} (${span(Math.max(0, now - Date.parse(row.since)))}), set by ${byText(row.by)}${why}; ${cardsText(row)}.`,
    "No session opens a question dialog, for anything: a question is text, and files itself when nobody answers.",
    `If the user says they are back, tell the coordinator, which turns it off; with none live, the backlog session does (\`${toolCmd.prd} away off\`).`,
  ].join("\n");
}

type Args =
  | { verb: "view"; json: boolean }
  | { verb: "console" }
  | { verb: "on"; why: string | null; cards: string | null }
  | { verb: "off" };

function readArgs(args: string[]): Args {
  const [verb, ...rest] = args;
  if (verb === undefined || verb === "--json") {
    if (rest.length) throw new Usage(`unexpected ${rest.join(" ")}`);
    return { verb: "view", json: verb === "--json" };
  }
  if (verb === "--console") {
    if (rest.length) throw new Usage(`--console takes nothing, not ${rest.join(" ")}`);
    return { verb: "console" };
  }
  if (verb === "off") {
    if (rest.length) throw new Usage(`off takes nothing, not ${rest.join(" ")}`);
    return { verb };
  }
  if (verb !== "on") throw new Usage(`unexpected ${verb}`);
  const got: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i], rest[i + 1]?.trim()];
    if (name !== "--why" && name !== "--cards") throw new Usage(`unexpected ${name}`);
    if (!value) throw new Usage(`${name} needs a value`);
    if (name in got) throw new Usage(`${name} given twice`);
    got[name] = value;
  }
  return { verb, why: got["--why"] ?? null, cards: got["--cards"] ?? null };
}

/** The session --cards names: its own project's (OWN) unless it says another. */
function namedIn(value: string, own: string | null): ProjectSession {
  const at = value.indexOf("/");
  const project = at < 0 ? own : value.slice(0, at);
  const session = value.slice(at + 1);
  if (!project) throw new Usage(`--cards ${value}: name its project too, <project>/${session}`);
  if (!isSessionName(session))
    throw new Usage(`--cards ${value}: ${session || "nothing"} is no session's name`);
  return { project, session };
}

/** What the command reads and does outside the switch; a test hands in its own. */
export type AwayGiven = {
  hub: HubCall;
  /** The machines the fleet's records name. */
  machines: () => string[];
  /** A send as the calling session. */
  sender: () => Promise<SendTo>;
  /** The console's request. */
  stdin: () => string;
  sleep: (ms: number) => Promise<unknown>;
};
/** The longest the machines are waited for: each publishes at least every 20 seconds. */
const WAIT_SEC = 40;
/** A row changed between this command's read and its write is read again, at most this often. */
const TRIES = 3;

type Said = (line: string) => void;
/** One machine's fact of a session, as the hub has it. */
type SessionFact = { machine: string; fact: Record<string, any> };

/** Lists the sessions of FACTS with a question dialog open, those that can't be told, and the UNSEEN machines. */
export function openDialogs(facts: SessionFact[], unseen: string[]): string[] {
  const named = ({ machine, fact }: SessionFact) => `${fact.project}/${fact.name} on ${machine}`;
  const open = facts.filter(({ fact }) => fact.asking === true);
  // An older release's facts don't say, and a question open for over an hour may have been dismissed.
  const unclear = facts.filter(({ fact }) => fact.risa && typeof fact.asking !== "boolean");
  return [
    ...(open.length
      ? [
          `Already stopped on an open question dialog, which away mode can't close; answer ${open.length === 1 ? "it" : "them"} before you go:`,
          ...open.map((f) => `  ${named(f)}${f.fact.askingSince ? `, since ${f.fact.askingSince}` : ""}`),
        ]
      : [
          `No session${unseen.length || unclear.length ? " seen" : ""} is stopped on an open question dialog.`,
        ]),
    ...(unclear.length
      ? [
          "May be stopped on one, look at them:",
          ...unclear.map(
            (f) =>
              `  ${named(f)}${f.fact.askingSince ? `, asked ${f.fact.askingSince}` : " (it can't be told)"}`,
          ),
        ]
      : []),
    ...(unseen.length
      ? [`Not checked: ${unseen.join(", ")} (no look at its sessions since the switch).`]
      : []),
  ];
}

/**
 * The MACHINES with no scan begun since the switch, waiting for all of them at most WAIT_SEC. By the hub's clock: a
 * scan began its age before it was published. One scan's time is let pass first, for a dialog the guard let through
 * just before the switch to show. A machine whose facts don't tell their age (an older release's) stays unseen.
 */
async function unseenOf(hub: HubCall, machines: string[], sleep: AwayGiven["sleep"]): Promise<string[]> {
  const step = tenderScanSec() * 1000;
  type Listed = { at: string | null; rows: { machine: string; seenAt: string; fact: Record<string, any> }[] };
  const listed = (): Listed => hub("facts.list", { kind: "tender" });
  await sleep(step);
  const first = listed();
  const since = Date.parse(first.at ?? "");
  const seen = new Set<string>();
  // A machine with no facts at all isn't waited for: its tender isn't running.
  const here = new Set(first.rows.map((r) => r.machine));
  for (let waited = step; seen.size < here.size && waited < WAIT_SEC * 1000; waited += step) {
    await sleep(step);
    for (const { machine, seenAt, fact } of listed().rows)
      if (here.has(machine) && Date.parse(seenAt) - Number(fact?.scanAgeMs ?? NaN) >= since)
        seen.add(machine);
  }
  return [...new Set([...machines, ...here])].filter((m) => !seen.has(m)).sort();
}

/** Every project's open cards, from the hub. */
const openCards = (hub: HubCall): { project: string; ask: Ask }[] =>
  hub("asks.openCards").filter(({ ask }: { ask: Ask }) => ask.card === true && awaitsAnswer(ask));

/** This machine's projects whose asks aren't on the hub yet: they are still files, which no other machine reads. */
const notOnHub = (hub: HubCall, env: NodeJS.ProcessEnv): string[] =>
  (loadMachineConfig({ env })?.repos ?? [])
    .map((r) => projectOf(r.path, env))
    .filter((project) => project !== null && !hub("asks.state", { project }).home) as string[];

/** What follows once it is on: the cards sent, and the open dialogs listed. Each failure is said; the switch stays on. */
async function afterOn(
  row: AwayMode,
  { hub, machines, sender, sleep }: Omit<AwayGiven, "stdin">,
  { env, out, err }: { env: NodeJS.ProcessEnv; out: Said; err: Said },
) {
  if (row.cards) {
    try {
      const cards = openCards(hub);
      const send = cards.length ? await sender() : null;
      let sent = 0;
      for (const { project, ask } of cards) {
        const said = send && mailCard(ask, project, row.cards, send);
        if (said) err(said);
        else sent++;
      }
      out(`Open cards sent to ${row.cards.project}/${row.cards.session}: ${sent}.`);
      const files = notOnHub(hub, env);
      if (files.length)
        err(
          `Not looked at, their asks not being on the hub yet: ${files.join(", ")}. Open cards there wait for the user.`,
        );
    } catch (e) {
      err(`The open cards weren't sent (${wordsOf(e)}): they wait for the user.`);
    }
  }
  try {
    out("Asking every machine which sessions are stopped on an open question dialog: under a minute.");
    const unseen = await unseenOf(hub, machines(), sleep);
    const { rows }: { rows: SessionFact[] } = hub("facts.list", { kind: "session" });
    if (row.cards) {
      const { project, session } = row.cards;
      if (!rows.some(({ fact }) => fact.project === project && fact.name === session))
        err(`No machine says that ${project}/${session} is running: cards wait until it is.`);
    }
    for (const line of openDialogs(rows, unseen)) out(line);
  } catch (e) {
    err(`Which sessions are stopped on an open question dialog couldn't be checked (${wordsOf(e)}).`);
  }
}

/** The row as the command prints it, in JSON: never set is off. */
const stateOf = (row: AwayMode | null) =>
  row ?? { on: false, since: null, by: null, why: null, cards: null, at: null };

/** Writes the tap's row NEXT over ROW; false: another came between. A write the hub never answered is looked for, as it may be in. */
function setByTap(next: AwayMode, row: AwayMode | null, to: { env: NodeJS.ProcessEnv; hub: HubCall | null }) {
  try {
    // One line on stderr is this command's word: the hub's own state isn't said beside it.
    return setAway(next, row, { ...to, log: () => {} });
  } catch (e) {
    if (!unserved(e)) throw e;
    try {
      if (refreshAway(to)?.at === next.at) return true;
    } catch {
      // fallback: the hub is still down, so whether it is in isn't known: said below
    }
    throw new Refusal(
      `the hub didn't answer the change (${wordsOf(e)}): away mode may or may not have changed, so look at it before you tap again`,
    );
  }
}

/** The user's tap in the console: RAW is its signed request, what is printed the answer. NOW: a test's time. */
async function fromConsole(
  raw: string,
  {
    env,
    hub,
    sender,
    now,
  }: Pick<AwayGiven, "sender"> & {
    env: NodeJS.ProcessEnv;
    hub: HubCall | null;
    now?: number;
  },
): Promise<string> {
  // The time once the request is read, which is never before it was made.
  const at = now ?? Date.now();
  const request = readAwayRequest(raw, readConsoleKey(env), at);
  const by = { machine: machineName(env), project: null, session: "console", role: null };
  // Another call's failure a moment ago must not refuse the user's tap: the hub is asked now.
  if (!hub) await askHub({ env });
  for (let i = 0; i < TRIES; i++) {
    const row = refreshAway({ env, hub });
    const does = consoleFlip(row, request);
    if (does !== "flip")
      return JSON.stringify({ changed: false, reason: does, state: stateOf(row), untold: [] });
    const next = nextAway(row, { on: request.on, by }, at);
    if (!setByTap(next, row, { env, hub })) continue;
    const untold = await tellFlip(next, { hub: hub ?? defaultHub(env), sender });
    return JSON.stringify({ changed: true, reason: null, state: stateOf(next), untold });
  }
  throw new Refusal("away mode is being changed by others just now, and this changed nothing: tap again");
}

/** `risa away` with ARGS, in MAIN's checkout: the exit code. */
export async function awayCommand(
  args: string[],
  {
    main,
    env = process.env,
    out = console.log,
    err = console.error,
    now: fixed,
    cwd = process.cwd(),
    given = {},
  }: {
    main: string;
    env?: NodeJS.ProcessEnv;
    out?: Said;
    err?: Said;
    now?: number;
    /** Where the command runs: outside MAIN there is no project to take a session's name in. */
    cwd?: string;
    given?: Partial<AwayGiven>;
  },
): Promise<number> {
  const now = fixed ?? Date.now();
  try {
    const asked = readArgs(args);
    const hub = given.hub ?? null;
    if (asked.verb === "view") {
      const read = awayNow({ env, hub });
      out(asked.json ? JSON.stringify({ ...stateOf(read.row), unread: read.unread }) : awayText(read, now));
      return 0;
    }
    if (!hub && !hubConfigured(env))
      throw new Refusal("away mode is kept on the hub, and none is configured: nothing was changed");
    if (asked.verb === "console") {
      const raw = (given.stdin ?? (() => readFileSync(0, "utf8")))();
      const sender = given.sender ?? (() => senderFrom(main, null, env));
      out(await fromConsole(raw, { env, hub, sender, now: fixed }));
      return 0;
    }
    const caller = callingSession(main, env);
    if (!mayFlip(caller))
      throw new Refusal(
        `away mode is turned on and off by a project's coordinator or backlog session, the inbox or the user's own terminal, not by ${caller?.name}: tell your project's backlog session by message`,
      );
    const own = caller ? caller.main : realpathSync(mainOrHere(cwd)) === realpathSync(main) ? main : null;
    const project = own && projectOf(own, env);
    const by = byHere(env, project);
    const on = asked.verb === "on";
    // A coordinator never talks to the user: what they must hear goes through its backlog session.
    const relays = caller?.kind === COORDINATOR_KIND;
    const cards = on && asked.cards ? namedIn(asked.cards, project) : null;
    let row: AwayMode | null = null;
    let was: AwayMode | null = null;
    for (let i = 0; i < TRIES && !row; i++) {
      was = awayNow({ env, hub }).row;
      const next = nextAway(was, { on, by, why: on ? asked.why : null, cards }, now);
      if (setAway(next, was, { env, hub })) row = next;
    }
    if (!row) throw new Refusal("another session is changing away mode: look at it and run this again");
    if (!on) {
      // Written even when it was off: a machine that saw another state last hears of this one.
      if (!was?.on) out("Away mode was off already.");
      else
        out(
          `Away mode is off. ${relays ? "Tell the backlog session, which shows the user what waited" : "Now show the user what waited"} (\`${toolCmd.prd} asks\`).`,
        );
      return 0;
    }
    out(awayText({ row, unread: null }, now));
    if (!cards)
      out(
        `If the user didn't say what happens to cards, ${relays ? "have the backlog session ask them" : "ask them"} in plain text; to have a session accept them, run it again with --cards <project>/<session>.`,
      );
    await afterOn(
      row,
      {
        hub: hub ?? defaultHub(env),
        machines:
          given.machines ??
          (() => Object.keys(machinesNow({ store: viewStore(main, env), now: Date.now(), env }))),
        sender: given.sender ?? (() => senderFrom(own ?? main, caller?.name ?? null, env)),
        sleep: given.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
      },
      { env, out, err },
    );
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      err(`${toolCmd.prd}: away: ${e.message}\n${USAGE}`);
      return 2;
    }
    if (e instanceof Refusal || e instanceof MessageError) err(`${toolCmd.prd}: ${e.message}`);
    else if (unserved(e))
      err(`${toolCmd.prd}: the hub can't be reached (${wordsOf(e)}): away mode is unchanged`);
    else err(`${toolCmd.prd}: away: ${wordsOf(e)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : process.cwd();
  const args = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  void awayCommand(args, { main }).then((code) => void (process.exitCode = code));
}
