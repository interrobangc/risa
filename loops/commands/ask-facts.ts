// The facts attention is handed for its asks (loops/attention/PAGE.md): the sessions and who waits on
// what, who takes an ask before the user, the registry's rows, and what the tidy retires a report on. Each is optional: a missing folder,
// backlog or ps gives none.
import { execFileSync } from "node:child_process";
import {
  doneTopicsOf,
  COORDINATOR_MIN,
  DISPATCHER_SESSIONS,
  RELAY_MIN,
  TENDER_MIN,
} from "../attention/door.ts";
import type { AskFacts, Live, RelayFacts, Windows } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import {
  CAPTAIN_SESSION,
  HOLDERS,
  defaultDir,
  factsPaths,
  fromOrchestrator,
  isHeadless,
  machineFlavor,
  readRecord,
  sessionFacts,
  sessionLabel,
  whoIsLive,
} from "../sessions/door.ts";
import type { Seat, SessionFacts } from "../sessions/door.ts";
import { minutesIn } from "../shared/minutes.ts";
import { kindOfName } from "../roles/door.ts";

/** The sessions beside the asks folder DIR (factsPaths), only NAMES when given; none when they can't be read. */
export const sessionsBeside = (dir: string, names?: string[]): SessionFacts =>
  sessionFacts(factsPaths(dir).sessionsDir, { names, orNone: true });

/**
 * The facts rankAsks reads, gathered from the asks folder (factsPaths): the session
 * records with their liveness, whether one waits on an ask (the process table, read only with a live
 * session) and the main checkout's registry rows.
 * Each is optional: a missing folder, backlog file or ps gives none. The registry module
 * loads lazily, so filing an ask needs no backlog/ beside loops/ (a fixture copying loops/ only).
 */
export async function gatherFacts(
  dir: string,
  facts: SessionFacts = sessionsBeside(dir),
): Promise<Omit<AskFacts, "sessions"> & { sessions: Seat[] }> {
  let rows: { topic: string; after?: string[] }[] = [];
  try {
    rows = await openRows(factsPaths(dir).main);
  } catch {
    // fallback: no backlog file there (or no backlog/ beside loops/): no rows
  }
  return { sessions: facts.seats, rows, waitedOn: facts.waitsOn };
}

/**
 * MAIN's open registry rows (not done), each its topic and `after` less the archived topics
 * (backlog's openTopics: one read, on the hub one call, RISA-2985); none for a missing backlog.
 * Backlog loads lazily (see gatherFacts). MAIN is the project's main checkout.
 */
export async function openRows(main: string): Promise<{ topic: string; after?: string[] }[]> {
  const { openTopics } = await import("../../backlog/door.ts");
  return openTopics(loadConfig().config, main);
}

/**
 * What `asks --tidy` retires reports on, from MAIN: doneTopics (attention's doneTopicsOf: the
 * registry rows flagged done and the archive's rows), settledTopics (those and the rows the
 * backlog's topicState calls idle: standing, no prd worktree, no triaged item) landed (a
 * commit is an ancestor of the local trunk or its origin copy) and fromOrchestrator. The backlog is read
 * in-process through its home with no fetch, as the bye check reads it; a missing or
 * unreadable backlog gives no topics, and a commit git can't place is not landed.
 * CONFIG (else the loaded one) names the trunk, the prd prefix and the backlog's home.
 * MAIN: the project's main checkout.
 */
export async function tidyFacts(
  main: string,
  { config = loadConfig().config }: { config?: Record<string, any> } = {},
): Promise<{
  doneTopics: Set<string>;
  settledTopics: Set<string>;
  landed: (sha: string) => boolean;
  fromOrchestrator: (session: string | null) => boolean;
}> {
  const trunk = config.branches.trunk;
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", main, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const seen = new Map<string, boolean>();
  const landed = (sha: string): boolean => {
    if (!seen.has(sha))
      seen.set(
        sha,
        [trunk, `origin/${trunk}`].some((ref) => {
          try {
            git(["merge-base", "--is-ancestor", sha, ref]);
            return true;
          } catch {
            // fallback: a commit git can't place is not landed
            return false;
          }
        }),
      );
    return seen.get(sha) === true;
  };
  try {
    const { readBacklog, topicState } = await import("../../backlog/door.ts");
    const read = readBacklog(config, main, { fetch: false, archived: true });
    const rows = read.topics();
    const doneTopics = doneTopicsOf(rows, read.archivedTopics());
    const prd = config.branches.prefixes.prd;
    let worktrees = new Set<string>();
    try {
      worktrees = new Set(
        [...git(["worktree", "list", "--porcelain"]).matchAll(/^branch refs\/heads\/(.+)$/gm)]
          .map((m: RegExpMatchArray) => m[1])
          .filter((b: string) => b.startsWith(prd))
          .map((b: string) => b.slice(prd.length)),
      );
    } catch {
      // fallback: no git: no worktrees
    }
    const waiting = new Map<string, number>();
    try {
      for (const i of read.items())
        if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    } catch {
      // fallback: no items section: none waiting
    }
    const idle = rows.filter((r) => topicState(r, { plans: new Set(), worktrees, waiting }) === "idle");
    const settledTopics = new Set([...doneTopics, ...idle.map((r) => r.topic)]);
    return { doneTopics, settledTopics, landed, fromOrchestrator };
  } catch {
    // fallback: no backlog (or no backlog/ beside loops/)
    return { doneTopics: new Set<string>(), settledTopics: new Set<string>(), landed, fromOrchestrator };
  }
}

/** A minutes setting of the environment (fractions allowed), else FALLBACK. */
export const minutesOf = (key: string, fallback: number): number => minutesIn(process.env[key], fallback);

/**
 * How long the go-between, the tender and the coordinator have a question, in minutes: RISA_ASK_RELAY_MIN,
 * RISA_TENDER_MIN and RISA_COORDINATOR_MIN.
 */
export const windowsOf = (): Required<Windows> => ({
  relayMin: minutesOf("RISA_ASK_RELAY_MIN", RELAY_MIN),
  tenderMin: minutesOf("RISA_TENDER_MIN", TENDER_MIN),
  coordinatorMin: minutesOf("RISA_COORDINATOR_MIN", COORDINATOR_MIN),
});

/** The sessions that take an ask before the user, no other record read. */
export const holdersBeside = (dir: string): SessionFacts => sessionsBeside(dir, HOLDERS);

/** Who is there to take an ask before the user. */
export const whoIsLiveIn = (dir: string): Live => whoIsLive(holdersBeside(dir).seats);

/** What the relay reads: gatherFacts, who takes an ask, and when the user last typed to a live go-between. */
export async function relayFacts(dir: string): Promise<RelayFacts> {
  const facts = sessionsBeside(dir);
  const live = whoIsLive(facts.seats);
  return {
    ...(await gatherFacts(dir, facts)),
    live,
    promptAt: live.goBetween ? facts.promptOf(CAPTAIN_SESSION) : null,
  };
}

/**
 * Whether a go-between attends: live by its record and, when its session's own heartbeat (its record's
 * pid, no subagent's) is known, keeping a background command that runs `asks --watch` (RISA-2218), or the
 * one wait, which runs it (`wait any`). No heartbeat under its pid (a fresh session, an earlier pid's, a
 * fixture): live by its record alone.
 */
export function goBetweenAttending(
  dir: string,
  facts: SessionFacts = sessionsBeside(dir, [CAPTAIN_SESSION]),
): boolean {
  if (!whoIsLive(facts.seats.filter((s) => s.name === CAPTAIN_SESSION)).goBetween) return false;
  const kept = facts.backgroundOf(CAPTAIN_SESSION);
  return !kept || kept.some((command) => /\basks --watch\b|\bwait any\b/.test(command));
}

/** NAME's record in the sessions folder DIR gives; null for no session's name or no such folder. */
function recordOf(dir: () => string, name: string): any {
  try {
    return readRecord(dir(), name);
  } catch {
    // fallback: not a session name, or no records folder: nothing known of it
    return null;
  }
}

/** Whether the asking session is headless: the record of RISA_SESSION_NAME, else SESSION, beside the asks folder DIR. */
export function askerHeadless(dir: string, session: string | null): boolean {
  const name = process.env.RISA_SESSION_NAME || session;
  return !!name && isHeadless(recordOf(() => factsPaths(dir).sessionsDir, name));
}

/** The label of session NAME, its record read in the sessions folder DIR gives, under the machine's flavor: "" under none. */
function labelOf(name: string, dir: () => string): string {
  const record = recordOf(dir, name);
  const kind = record?.kind || kindOfName(name);
  if (!kind) return "";
  const { remote = null, by = null, role = null } = record ?? {};
  const label = sessionLabel({ name, kind, remote, by, role }, machineFlavor());
  return label ? `${label} · ` : "";
}

/**
 * The label the asking session (RISA_SESSION_NAME) puts before its push (`Captain Sisko · `): "" without
 * a session, or for the dispatcher's own asks.
 */
export function pushLabel(session: string | null): string {
  const name = process.env.RISA_SESSION_NAME;
  if (!name || DISPATCHER_SESSIONS.includes(session ?? "") || DISPATCHER_SESSIONS.includes(name)) return "";
  return labelOf(name, defaultDir);
}

/** The label of an ask's SESSION, for whoever pushes in its place, read beside the asks folder DIR. */
export const askerLabel = (dir: string, session: string | null): string =>
  !session || DISPATCHER_SESSIONS.includes(session)
    ? ""
    : labelOf(session, () => factsPaths(dir).sessionsDir);
