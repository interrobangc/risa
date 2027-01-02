// What the machine's incident watches (incident.ts), as it is now: the hub, each working project's dispatcher and
// backlog session here, and the other machines that lead a project. What can't be read is `unknown`, never up or down.
import { readFileSync } from "node:fs";
import { asksDirOf } from "../attention/door.ts";
import { configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { INBOX_LEAD } from "../fleet/door.ts";
import { CAPTAIN_SESSION, sessionFacts, sessionsDirOf } from "../sessions/door.ts";
import { sessionsKept } from "../shared/dispatch-names.ts";
import { hubConfigured, hubReading } from "../store/hub-outage.ts";
import { thisMachine } from "../store/live-backend.ts";
import { pathsOf } from "./lock-holder.ts";
import { pidAlive, readIntent, readWatchdogState } from "./marks.ts";
import { readShared } from "./shared-read.ts";
import { readState } from "./state.ts";
import { CAP_RESTARTS, restartsIn } from "./watchdog-rules.ts";
import type { WatchdogState } from "./watchdog-rules.ts";

/** One thing that can be down. TAG: its outage's, the same on every machine that sees it. */
export type Watched = {
  name: string;
  tag: string;
  state: "up" | "down" | "unknown";
  /** Since when, where its own state says so (ms). */
  since?: number | null;
  /** The project it is of, as the hub names it. */
  project?: string;
  /** What more is known of it, for the alarm. */
  detail?: string;
  /** It may last for days, so it hushes no recover's report. */
  lasting?: boolean;
};
export type Lead = { project: string; machine: string };
type HubCall = (op: string, args?: any) => any;
type Out = (line: string) => void;

export const HUB = "the hub";
export const MACHINE_TAG = "machine:";
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Whether REPO's dispatcher last ended by an error of its own: it freed its lock and kept no intent, as a clean stop does. */
const crashedAt = (repo: string) => readState(pathsOf(repo).state).stopped?.crashed === true;

type Dispatcher = Pick<Watched, "detail" | "lasting"> & { state: "running" | "stopped" | "down" };

/**
 * REPO's dispatcher, from its files: stopped (a clean stop, never started, or left down by the user's answer to the
 * cap's question), running (its lock's pid alive), else down: a lock whose pid is gone, a kept intent to reopen, or a
 * crash.
 * No time it went down: the watchdog's failed spell may have begun with a crashed session.
 */
export function dispatcherAt(repo: string, now: number): Dispatcher {
  let lockPid: number | null = null;
  try {
    lockPid = Number(readFileSync(pathsOf(repo).lock, "utf8").trim()) || 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (lockPid !== null && pidAlive(lockPid)) return { state: "running" };
  if (lockPid === null && !readIntent(repo) && !crashedAt(repo)) return { state: "stopped" };
  const w: WatchdogState = readWatchdogState<WatchdogState>(repo) ?? {};
  const failed = Array.isArray(w.lastFailed) ? w.lastFailed.map(String).join("; ") : "";
  if (restartsIn(w.restarts, now).length >= CAP_RESTARTS) {
    if (w.capLeft) return { state: "stopped" };
    const asked = w.capAsk
      ? `question ${w.capAsk} asks you whether to start it again`
      : "you will be asked whether to start it again";
    return { state: "down", lasting: true, detail: `it kept failing, so ${asked}` };
  }
  return { state: "down", ...(failed ? { detail: `its last recover's failures: ${failed}` } : {}) };
}

/** Whether REPO's own backlog session runs. */
function chatAt(repo: string): Watched["state"] {
  const facts = sessionFacts(sessionsDirOf(repo), {
    names: [CAPTAIN_SESSION],
    strict: true,
    fresh: true,
  });
  const { state } = facts.liveOf(CAPTAIN_SESSION);
  return state === "live" ? "up" : state === "dead" ? "down" : "unknown";
}

/** READ's answer; undefined, SAID, for one that failed. */
function tried<T>(what: string, out: Out, read: () => T): T | undefined {
  try {
    return read();
  } catch (e) {
    out(`incident: ${what} couldn't be read: ${why(e)}`);
    return undefined;
  }
}

/** The projects' leads by CALL, the inbox session's own left out; undefined: not read. */
const leadsBy = (call: HubCall, out: Out) =>
  tried("the projects' leads", out, () => {
    const { ready, leads } = call("leads.list", {});
    if (!ready) throw new Error("the hub keeps none yet");
    return leads
      .filter((l: Lead) => l.project !== INBOX_LEAD)
      .map(({ project, machine }: Lead) => ({ project, machine })) as Lead[];
  });

/** The machine whose backlog chat beats in its seat, by project, by CALL; undefined: not read. */
const chatsBy = (call: HubCall, out: Out) =>
  tried("the seats", out, () => {
    const { ready, seats } = call("seats.list", {});
    // A hub from before the seats: nobody sits, so each is its lead's.
    const sat = (ready ? seats : []) as { project: string; role: string; machine: string; lapsed: boolean }[];
    return Object.fromEntries(
      sat
        .filter((s) => s.role === CAPTAIN_SESSION && s.machine && !s.lapsed)
        .map((s) => [s.project, s.machine]),
    );
  });

/** The machines whose state tender published within its facts' life, by CALL; undefined: not read. */
const heardBy = (call: HubCall, out: Out) =>
  tried("the machines' facts", out, () => {
    const { ready, rows } = call("facts.list", { kind: "tender" });
    if (!ready) throw new Error("the hub keeps none yet");
    return new Set<string>(rows.map((r: { machine: string }) => r.machine));
  });

type Asked = {
  env: NodeJS.ProcessEnv;
  now: number;
  /** The working projects' main checkouts. */
  repos: string[];
  /** The leads as last read. */
  leads?: Lead[];
  /** The machine each project's backlog chat beats on, as last read. */
  chats?: Record<string, string>;
  /** The tags of what is down in the open incident. */
  open: string[];
  hub: HubCall;
  out: Out;
};

/** REPO's dispatcher and, where one is to be kept here, its backlog session. */
function projectThings(repo: string, { env, now, leads, chats, out }: Asked): Watched[] {
  const path = configIn(repo);
  if (!path) throw new Error(`no project config in ${repo}`);
  const project = storeNameOf(loadConfig({ path, env, peer: true }).config);
  const here = thisMachine(env);
  const { state, ...more } = dispatcherAt(repo, now);
  const dispatcher: Watched = {
    ...more,
    name: `${project}'s dispatcher`,
    // Its machine too: a project may run on two, each with a dispatcher of its own.
    tag: `dispatcher:${project}:${here}`,
    project,
    state: state === "down" ? "down" : "up",
  };
  // Stopped by the user: its backlog session is nobody's to keep.
  if (state === "stopped" || !sessionsKept(env)) return [dispatcher];
  // Its seat's machine; with nobody at work there, the one that does the chores. No lead, as with no store: it is this machine's.
  const home = chats?.[project] ?? leads?.find((l) => l.project === project)?.machine;
  if (home && home !== here) return [dispatcher];
  // Stopped by the user's answer to the keep-alive's question, until the dispatcher starts anew.
  if (readState(pathsOf(repo).state).keepAlive?.[CAPTAIN_SESSION]?.stopped) return [dispatcher];
  const chat = tried(`${project}'s backlog session`, out, () =>
    readShared({ p: { asks: asksDirOf(repo, {}), main: repo }, env, path }).on ? null : chatAt(repo),
  );
  if (chat === null) return [dispatcher];
  // With a hub whose leads were never read, whose it is to keep isn't known.
  const known = leads !== undefined || !hubConfigured(env);
  return [
    dispatcher,
    {
      name: `${project}'s backlog session`,
      tag: `backlog:${project}`,
      project,
      state: known ? (chat ?? "unknown") : "unknown",
      lasting: true,
    },
  ];
}

/**
 * Everything watched, and the leads and the chats' machines to keep for a tick that can't read them. WHOLE: no project was left out as unread.
 * HEARD: the machines heard from, whatever they lead; absent: not read.
 */
export function watchedNow(asked: Asked): {
  watched: Watched[];
  whole: boolean;
  leads?: Lead[];
  chats?: Record<string, string>;
  heard?: Set<string>;
} {
  const { env, now, repos, open, hub, out } = asked;
  const reading = hubReading({ env, now });
  const asks = reading.state === "up" && hubConfigured(env);
  const leads = (asks ? leadsBy(hub, out) : undefined) ?? asked.leads;
  const chats = (asks ? chatsBy(hub, out) : undefined) ?? asked.chats;
  const heard = asks ? heardBy(hub, out) : undefined;
  const watched: Watched[] = [{ name: HUB, tag: "hub", ...reading }];
  let whole = true;
  for (const repo of repos) {
    const things = tried(`the project in ${repo}`, out, () =>
      projectThings(repo, { ...asked, leads, chats }),
    );
    if (things) watched.push(...things);
    else whole = false;
  }
  const here = thisMachine(env);
  // One that went silent is watched until it is heard from, though another machine leads its projects by then.
  const silent = open.filter((t) => t.startsWith(MACHINE_TAG)).map((t) => t.slice(MACHINE_TAG.length));
  for (const machine of new Set([...(leads ?? []).map((l) => l.machine), ...silent])) {
    if (machine === here) continue;
    watched.push({
      name: `the machine ${machine}`,
      tag: `${MACHINE_TAG}${machine}`,
      state: !heard ? "unknown" : heard.has(machine) ? "up" : "down",
      detail: "not heard from on the hub: off, asleep, cut off, or only its state tender stopped",
      lasting: true,
    });
  }
  return { watched, whole, leads, chats, heard };
}
