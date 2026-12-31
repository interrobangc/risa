// `risa ping` and `risa alarm`: a session rings the user's phone (attention's phone-ring.ts files the notice, or sends
// it from this machine when the hub is down).
//
//   node phone.ts ping --main <main checkout> "<text>" --said "<the user's words>"   a ping the user asked for
//   node phone.ts alarm --main <main> "<what is broken>" [--another]                 an alarm: something badly broken
//   node phone.ts alarm --main <main> --over ["<how it ended>"] [--id <id>]          the caller's own is over, or ID
//
// One agent's alarm is open for the whole fleet at a time: a second rings nothing and says who raised the first, and
// --another rings all the same. An alarm that is raised also goes to the project's coordinator as a message, so someone
// works on it. Exit 1 with one line when nothing rang, 2 for arguments that make no sense.
import { randomUUID } from "node:crypto";
import { AGENT_TAG, clock, endAlarm, openAlarms, ring } from "../attention/door.ts";
import type { NewNotice, RingBy, Rung } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { loadMachineConfig, phoneOf } from "../config/machine.ts";
import { machineName } from "../config/machine-name.ts";
import { deliverLocal, ownMailbox } from "../messaging/door.ts";
import { kindOfName } from "../roles/door.ts";
import { callingSession, machineFlavor, sessionLabel } from "../sessions/door.ts";
import type { Calling } from "../sessions/door.ts";
import { COORDINATOR_KIND } from "../shared/dispatch-names.ts";
import { isMain } from "../shared/is-main.mjs";
import { projectOf } from "./away-answer.ts";

const MAX_PING = 200;
const MAX_ALARM = 800;
const PING_USAGE = `usage: ${toolCmd.prd} ping "<text>" --said "<the user's words that asked for it>"`;
const ALARM_USAGE = `usage: ${toolCmd.prd} alarm "<what is broken>" [--another] | alarm --over ["<how it ended>"] [--id <id>]`;

/** Nothing rang, or nothing ended: exit 1 with its reason. */
class Refusal extends Error {}
/** Arguments that make no sense: exit 2. */
class Usage extends Error {}

type Args = { text: string | null; values: Record<string, string>; flags: Set<string> };

/** ARGS as one text at most, the VALUED options and the FLAGS. */
function readArgs(args: string[], valued: string[], flags: string[]): Args {
  const got: Args = { text: null, values: {}, flags: new Set() };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (flags.includes(arg)) got.flags.add(arg);
    else if (valued.includes(arg)) {
      const value = args[++i]?.trim();
      if (!value || value.startsWith("--")) throw new Usage(`${arg} needs a value`);
      got.values[arg] = value;
    } else if (arg.startsWith("--")) throw new Usage(`unknown option ${arg}`);
    else if (got.text !== null) throw new Usage("the text is one argument, in quotes");
    else got.text = arg.trim();
  }
  return got;
}

function checkText(text: string | null, max: number): string {
  if (!text) throw new Usage("no text");
  if (text.length > max) throw new Usage(`the text has ${text.length} characters, and a phone shows ${max}`);
  return text;
}

/** Who calls: its project, its name there, and what the phone calls it. */
type Caller = { project: string; main: string; session: string | null; kind: string | null; label: string };

function callerOf(main: string, env: NodeJS.ProcessEnv): Caller {
  const calling: Calling | null = callingSession(main, env);
  const own = calling?.main ?? main;
  const project = projectOf(own, env);
  if (!project) throw new Refusal(`${own} has no project config, so nothing says which project rings`);
  if (!calling) return { project, main: own, session: null, kind: null, label: project };
  const kind = calling.kind || kindOfName(calling.name);
  const label = sessionLabel({ ...calling, kind }, machineFlavor()) || calling.name;
  return { project, main: own, session: calling.name, kind, label: `${label} (${project})` };
}

type Given = Pick<RingBy, "hub" | "send"> & { mail?: (to: Caller, text: string) => void };
type Run = {
  caller: Caller;
  by: RingBy;
  out: (line: string) => void;
  err: (line: string) => void;
  given: Given;
};

/** The id of what rang, or a Refusal. */
function rang(rung: Rung): string {
  if (rung.how === "failed") throw new Refusal(`nothing rang: ${rung.why}`);
  // Only an agent's alarm can be open already, and its caller looks at that first.
  if (rung.how === "open") throw new Refusal("nothing rang: an alarm of this kind is open already");
  return rung.id;
}

const howSent = (rung: Rung) =>
  rung.how === "sent" ? "sent from this machine, as the hub can't be reached" : "on its way to the phone";

function ping(args: string[], { caller, by, out }: Run) {
  const { text, values } = readArgs(args, ["--said"], []);
  const words = checkText(text, MAX_PING);
  const said = values["--said"];
  if (!said)
    throw new Usage(`a ping is only for a user who asked you for it: quote them with --said "<their words>"`);
  const { project, session, label } = caller;
  const rung = ring({ kind: "ping", project, session, title: label, text: words, said }, by);
  rang(rung);
  out(`Pinged: ${howSent(rung)}.`);
}

/** The message to the project's coordinator that an alarm was raised. */
function mailAlarm({ project, main, session }: Caller, text: string) {
  const from = { project, machine: machineName(), session };
  deliverLocal(ownMailbox(main), { from, to: project, text, now: Date.now() }, { env: process.env });
}

function raise(args: Args, { caller, by, out, err, given }: Run) {
  const text = checkText(args.text, MAX_ALARM);
  const { project, session, label } = caller;
  const tag = args.flags.has("--another") ? `${AGENT_TAG}:${randomUUID().slice(0, 8)}` : AGENT_TAG;
  const alarm: NewNotice = { kind: "alarm", project, session, tag, title: `Alarm from ${label}`, text };
  const rung = ring(alarm, by);
  if (rung.how === "open") {
    const { open } = rung;
    const who = open.session ? `${open.project}/${open.session}` : `${open.project}'s user`;
    out(
      `Nothing rang: ${who} raised an alarm at ${clock(open.created_at)} that is still open (${open.id}): "${open.text}". If yours is another outage, run this again with --another.`,
    );
    return;
  }
  if (caller.kind !== COORDINATOR_KIND)
    try {
      const told = rung.how === "failed" ? "but no phone took it" : "and the user's phone rings";
      (given.mail ?? mailAlarm)(
        caller,
        `${session ?? "The user's own terminal"} raised an alarm, ${told}: ${text} See that someone works on it.`,
      );
    } catch (e) {
      err(
        `${toolCmd.prd}: alarm: the coordinator wasn't told: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  const id = rang(rung);
  out(`Alarm ${id}: ${howSent(rung)}. When it is over: ${toolCmd.prd} alarm --over "<how it ended>".`);
}

function over(args: Args, { caller, by, out }: Run) {
  const asked = args.values["--id"];
  const isAgents = (tag: string | null) => tag === AGENT_TAG || Boolean(tag?.startsWith(`${AGENT_TAG}:`));
  const agents = openAlarms(by).filter((a) => isAgents(a.tag));
  const mine = agents.filter((a) =>
    asked ? a.id === asked : a.project === caller.project && a.session === caller.session,
  );
  if (!mine.length)
    throw new Refusal(
      `${asked ? `no session's open alarm has the id ${asked}` : "you have no open alarm"}. Open now: ${agents.map((a) => `${a.id} (${a.project}/${a.session ?? "user"})`).join(", ") || "none"}`,
    );
  if (mine.length > 1)
    throw new Refusal(
      `you have ${mine.length} open alarms, so say which with --id: ${mine.map((a) => `${a.id} ("${a.text}")`).join(", ")}`,
    );
  const [{ id, title, text }] = mine;
  const ended = endAlarm({ id, title: `Over: ${title}`, text: args.text || `Over: ${text}` }, by);
  if (ended.how === "failed") throw new Refusal(`the alarm is still open: ${ended.why}`);
  if (ended.how === "none") throw new Refusal(`alarm ${id} was ended meanwhile`);
  out(
    `Alarm ${id} is over${ended.told ? ", and the user's phone is told" : ": it never reached a phone, so nothing is sent"}.`,
  );
}

function alarm(args: string[], run: Run) {
  const read = readArgs(args, ["--id"], ["--another", "--over"]);
  if (read.flags.has("--over")) {
    if (read.flags.has("--another")) throw new Usage("--over takes no --another");
    if (read.text) checkText(read.text, MAX_ALARM);
    return over(read, run);
  }
  if (read.values["--id"]) throw new Usage("--id goes with --over");
  raise(read, run);
}

/** `risa ping` or `risa alarm` (VERB) with ARGS, in MAIN's checkout: the exit code. */
export function phoneCommand(
  [verb, ...args]: string[],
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
    out?: (line: string) => void;
    err?: (line: string) => void;
    now?: number;
    /** A test's hub, sender and mail. */
    given?: Given;
  },
): number {
  const usage = verb === "ping" ? PING_USAGE : ALARM_USAGE;
  try {
    const { hub, send } = given;
    const by: RingBy = {
      phone: phoneOf(loadMachineConfig({ env })),
      env,
      now,
      ...(hub ? { hub } : {}),
      ...(send ? { send } : {}),
    };
    (verb === "ping" ? ping : alarm)(args, { caller: callerOf(main, env), by, out, err, given });
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      err(`${toolCmd.prd}: ${verb}: ${e.message}\n${usage}`);
      return 2;
    }
    err(`${toolCmd.prd}: ${verb}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  const [verb, ...argv] = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : process.cwd();
  const args = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  process.exitCode = phoneCommand([verb, ...args], { main });
}
