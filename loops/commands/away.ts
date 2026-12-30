// `risa away`: away mode, the fleet's one switch (sessions' away.ts keeps it). While it is on, no session in any
// project opens a question dialog.
//
//   node away.ts --main <main checkout> [--json]     whether it is on, since when, who set it, what happens to cards
//   node away.ts --main <main> on [--why "<words>"] [--cards [<project>/]<session>]
//   node away.ts --main <main> off
//
// `on` while on replaces the row and keeps its start. Cards wait for the user unless --cards names the session that
// accepts them: that one is sent every open card, and warned of when no machine has it live. Once it is on, the
// sessions already stopped on an open question dialog are listed, as the guard can't close one, and so is each
// machine that couldn't be asked. Only a main backlog session, the inbox and the user's own terminal turn it on or off.
import { awaitsAnswer } from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { ConfigError, configIn, storeNameOf, toolCmd } from "../config/config.ts";
import { machinesNow } from "../fleet/door.ts";
import { awayNow, byHere, callingSession, mayFlip, nextAway, setAway } from "../sessions/door.ts";
import type { AwayMode, AwayRead, ProjectSession } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { isSessionName } from "../shared/session-name.ts";
import { span } from "../shared/span.ts";
import { byText } from "../shared/written-by.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { defaultHub, unserved } from "../store/live-backend.ts";
import { mailCard, senderFrom } from "./card-mail.ts";
import type { SendTo } from "./card-mail.ts";
import { viewStore } from "./fleet-args.ts";
import { configAt } from "./fleet-view.ts";

type HubCall = (op: string, args?: any) => any;
const USAGE = `usage: ${toolCmd.prd} away [--json] | away on [--why "<words>"] [--cards [<project>/]<session>] | away off`;
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
    "No session opens a question dialog, for anything: file the question, and push only what the asks commands say to push.",
  ].join("\n");
}

type Args =
  | { verb: "view"; json: boolean }
  | { verb: "on"; why: string | null; cards: string | null }
  | { verb: "off" };

function readArgs(args: string[]): Args {
  const [verb, ...rest] = args;
  if (verb === undefined || verb === "--json") {
    if (rest.length) throw new Usage(`unexpected ${rest.join(" ")}`);
    return { verb: "view", json: verb === "--json" };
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
};

type Said = (line: string) => void;
/** One machine's fact of a session, as the hub has it. */
type SessionFact = { machine: string; fact: Record<string, any> };

/** Lists the sessions of FACTS with a question dialog open, and which of MACHINES couldn't be asked. */
export function openDialogs(facts: SessionFact[], machines: string[]): string[] {
  const seen = new Set(facts.map((f) => f.machine));
  // An older release's facts don't say.
  const silent = facts
    .filter(({ fact }) => fact.risa && typeof fact.asking !== "boolean")
    .map((f) => f.machine);
  const unknown = [...new Set([...machines.filter((m) => !seen.has(m)), ...silent])].sort();
  const open = facts
    .filter(({ fact }) => fact.asking === true)
    .map(
      ({ machine, fact }) =>
        `  ${fact.project}/${fact.name} on ${machine}${fact.askingSince ? `, since ${fact.askingSince}` : ""}`,
    );
  return [
    ...(open.length
      ? [
          `Already stopped on an open question dialog, which away mode can't close; answer ${open.length === 1 ? "it" : "them"} before you go:`,
          ...open,
        ]
      : [`No session${unknown.length ? " seen" : ""} is stopped on an open question dialog.`]),
    ...(unknown.length ? [`Not checked: ${unknown.join(", ")} (nothing on the hub says).`] : []),
  ];
}

/** Every project's open cards, from the hub. */
function openCards(hub: HubCall): { project: string; ask: Ask }[] {
  const projects: { key: string }[] = hub("records.list", { kind: "digest" });
  return projects.flatMap(({ key: project }) =>
    (hub("asks.list", { project }) as { ask: Ask }[])
      .map(({ ask }) => ({ project, ask }))
      .filter(({ ask }) => ask.card === true && awaitsAnswer(ask)),
  );
}

/** What follows once it is on: the cards sent, and the open dialogs listed. Each failure is said; the switch stays on. */
async function afterOn(row: AwayMode, { hub, machines, sender }: AwayGiven, out: Said, err: Said) {
  if (row.cards) {
    try {
      const cards = openCards(hub);
      const send = cards.length ? await sender() : null;
      let sent = 0;
      for (const { project, ask } of cards) {
        const failed = send && mailCard(ask, project, row.cards, send);
        if (failed) err(failed);
        else sent++;
      }
      out(`Open cards sent to ${row.cards.project}/${row.cards.session}: ${sent}.`);
    } catch (e) {
      err(`The open cards weren't sent (${wordsOf(e)}): they wait for the user.`);
    }
  }
  try {
    const { rows }: { rows: SessionFact[] } = hub("facts.list", { kind: "session" });
    if (row.cards) {
      const { project, session } = row.cards;
      if (!rows.some(({ fact }) => fact.project === project && fact.name === session))
        err(`No machine says that ${project}/${session} is running: cards wait until it is.`);
    }
    for (const line of openDialogs(rows, machines())) out(line);
  } catch (e) {
    err(`Which sessions are stopped on an open question dialog couldn't be checked (${wordsOf(e)}).`);
  }
}

/** `risa away` with ARGS, in MAIN's checkout: the exit code. */
export async function awayCommand(
  args: string[],
  {
    main,
    env = process.env,
    out = console.log,
    err = console.error,
    now = Date.now(),
    given = {},
  }: {
    main: string;
    env?: NodeJS.ProcessEnv;
    out?: Said;
    err?: Said;
    now?: number;
    given?: Partial<AwayGiven>;
  },
): Promise<number> {
  try {
    const asked = readArgs(args);
    const hub = given.hub ?? null;
    if (asked.verb === "view") {
      const read = awayNow({ env, hub });
      const off = { on: false, since: null, by: null, why: null, cards: null, at: null };
      out(asked.json ? JSON.stringify({ ...(read.row ?? off), unread: read.unread }) : awayText(read, now));
      return 0;
    }
    if (!hub && !hubConfigured(env))
      throw new Refusal("away mode is kept on the hub, and none is configured: nothing was changed");
    const caller = callingSession(main, env);
    if (!mayFlip(caller))
      throw new Refusal(
        `away mode is turned on and off by a project's backlog session, the inbox or the user's own terminal, not by ${caller?.name}: tell your project's backlog session by message`,
      );
    const project = projectOf(main, env);
    const by = byHere(env, project);
    const on = asked.verb === "on";
    const cards = on && asked.cards ? namedIn(asked.cards, project) : null;
    const { row: prev } = awayNow({ env, hub });
    if (!on && !prev?.on) {
      // Written all the same: a machine that saw another state last hears of this one.
      setAway(nextAway(prev, { on, by }, now), { env, hub });
      out("Away mode was off already.");
      return 0;
    }
    const row = nextAway(prev, { on, by, why: on ? asked.why : null, cards }, now);
    setAway(row, { env, hub });
    if (!on) {
      out("Away mode is off: question dialogs open again.");
      return 0;
    }
    out(awayText({ row, unread: null }, now));
    await afterOn(
      row,
      {
        hub: hub ?? defaultHub(env),
        machines:
          given.machines ??
          (() => Object.keys(machinesNow({ store: viewStore(main, env), now: Date.now(), env }))),
        sender: given.sender ?? (() => senderFrom(main, caller?.name ?? null, env)),
      },
      out,
      err,
    );
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      err(`${toolCmd.prd}: away: ${e.message}\n${USAGE}`);
      return 2;
    }
    if (e instanceof Refusal) err(`${toolCmd.prd}: ${e.message}`);
    else if (unserved(e))
      err(`${toolCmd.prd}: the hub can't be reached (${wordsOf(e)}): away mode is unchanged`);
    else err(`${toolCmd.prd}: away: ${wordsOf(e)}`);
    return 1;
  }
}

/** MAIN's project by its config; null outside one. */
function projectOf(main: string, env: NodeJS.ProcessEnv): string | null {
  if (!configIn(main)) return null;
  try {
    return storeNameOf(configAt(main, env));
  } catch (e) {
    if (e instanceof ConfigError) return null;
    throw e;
  }
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : process.cwd();
  const args = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  void awayCommand(args, { main }).then((code) => void (process.exitCode = code));
}
