// The state tender's scan of who works in the seats here (lead-handover, RISA-6352): for each checkout, the standing
// sessions whose record's launch is live and the dispatcher that isn't stuck, each by its launch. What can't be read
// isn't listed, so it isn't beaten for: a seat taken over wrongly is harmless, as the hub refuses the one before.
import { asksConfigOf, asksDirOf } from "../attention/door.ts";
import { dispatcherHere, pathsOf, readState } from "../dispatch/door.ts";
import { SESSION_SEATS, targetOf } from "../fleet/door.ts";
import type { Scanners } from "../fleet/door.ts";
import { liveState, passProbe } from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";

type Scan = Parameters<Scanners["seats"]>[0];
type Working = ReturnType<Scanners["seats"]>[number];
type Records = { name: string; record: SessionRecord }[];

/** The launch of MAIN's dispatcher while it works, or null: none runs, it is stuck, or the state names another's. */
export function dispatcherLaunch(main: string, { now, env }: Pick<Scan, "now" | "env">): string | null {
  const unread = (file: string, e: Error) => {
    throw new Error(`${file}: ${e.message}`);
  };
  const { pid, alive, stale } = dispatcherHere(main, { now, env: env as NodeJS.ProcessEnv, unread });
  if (!alive || stale) return null;
  const { state } = pathsOf(main);
  const { launch } = readState(state, (e) => unread(state, e));
  return launch && launch.pid === pid ? launch.id : null;
}

/** Who works for each of CHECKOUTS; RECORDSOF: one's session records. A checkout that fails is told and left out. */
export function seatScan(
  { checkouts, now, env, log }: Scan,
  recordsOf: (main: string) => Records,
): Working[] {
  return checkouts.flatMap(([key, main]) => {
    try {
      const project = targetOf(asksConfigOf(asksDirOf(main, {}), env as NodeJS.ProcessEnv), env)?.project;
      // No store: its roles have no seats.
      if (!project) return [];
      const standing = recordsOf(main).filter(
        ({ name, record }) => record.kind === name && record.launchId && !record.ended,
      );
      const probe = passProbe(standing, now, { warn: log });
      const sessions = SESSION_SEATS.flatMap((role): Working[] => {
        const record = standing.find((r) => r.name === role)?.record;
        if (!record || liveState(record, { now, probe }).state !== "live") return [];
        return [{ project, role, launch: String(record.launchId) }];
      });
      const launch = dispatcherLaunch(main, { now, env });
      return launch ? [...sessions, { project, role: "dispatcher", launch }] : sessions;
    } catch (e) {
      log(`who works in the seats of ${key} (${main}) isn't known: ${e instanceof Error ? e.message : e}`);
      return [];
    }
  });
}
