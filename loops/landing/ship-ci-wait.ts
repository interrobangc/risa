// The ship's CI wait (RISA-1499): a ship phase refused because CI hasn't finished on
// its commit waits for that run, then runs again (ship.ts's runShip), instead of
// failing the ship and leaving a ship-after-CI job to someone.
//
//   ciPending(tail)              pure: the short sha a refusal names, as release/ship.ts's
//                                ciVerdict prints it ("CI is still running on <sha>" or
//                                "no CI run on <sha>"; the last one in TAIL), else null
//   waitStep({ runs, sha, startedAt, now, limitMin })   pure: "done" when the sha has runs
//                                and every one is completed (green or red: the rerun phase
//                                judges it), else "give-up" once LIMITMIN have passed since
//                                STARTEDAT, else "wait". Unreadable runs (null) wait.
//   waitForCi(sha, { listRuns, sleep, now, limitMin, print })   polls LISTRUNS every 30 s
//                                until waitStep isn't "wait"; prints "waiting for CI on <sha>"
//                                once, then a line each 5 min. { step, minutes }.
//   ghRuns(short)                the default listing: the CI client's commitRuns (the newest runs
//                                merged with --commit, RISA-1712) when git resolves SHORT to a
//                                full sha here, else listRuns' newest
import { spawnSync } from "node:child_process";
import { ciClient } from "../testing/door.ts";

/** How often the wait reads the runs. */
export const POLL_MS = 30_000;
/** How often a long wait says it is still waiting. */
export const SAY_MS = 5 * 60_000;
/** The default limit, in minutes (--ci-wait). */
export const DEFAULT_CI_WAIT_MIN = 60;

const PENDING = /(?:CI is still running on|no CI run on) ([0-9a-f]{7,40})\b/g;

/** The short sha a CI-pending refusal in TAIL names (the last one), or null. */
export function ciPending(tail: string) {
  const all = [...tail.matchAll(PENDING)];
  return all.at(-1)?.[1] ?? null;
}

/** A run as the wait reads it. */
export type CiRun = { headSha?: string; status?: string };

/** The wait's next step. */
export function waitStep({
  runs,
  sha,
  startedAt,
  now,
  limitMin,
}: {
  runs: CiRun[] | null;
  sha: string;
  startedAt: number;
  now: number;
  limitMin: number;
}): "wait" | "done" | "give-up" {
  const mine = (runs ?? []).filter((r) => (r.headSha ?? "").startsWith(sha));
  if (mine.length && mine.every((r) => r.status === "completed")) return "done";
  if (now - startedAt >= limitMin * 60_000) return "give-up";
  return "wait";
}

/** Waits for CI on SHA (short) to finish, or LIMITMIN to pass. */
export async function waitForCi(
  sha: string,
  {
    listRuns: list = ghRuns,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
    limitMin,
    print = (line) => process.stdout.write(`${line}\n`),
    pollMs = POLL_MS,
  }: {
    listRuns?: (sha: string) => CiRun[] | null | Promise<CiRun[] | null>;
    sleep?: (ms: number) => Promise<unknown>;
    now?: () => number;
    limitMin: number;
    print?: (line: string) => void;
    pollMs?: number;
  },
): Promise<{ step: "done" | "give-up"; minutes: number }> {
  const startedAt = now();
  const minutes = () => Math.round((now() - startedAt) / 60_000);
  print(`waiting for CI on ${sha}`);
  let said = startedAt;
  for (;;) {
    const step = waitStep({ runs: await list(sha), sha, startedAt, now: now(), limitMin });
    if (step !== "wait") return { step, minutes: minutes() };
    if (now() - said >= SAY_MS) {
      print(`still waiting for CI on ${sha} (${minutes()} min)`);
      said = now();
    }
    await sleep(pollMs);
  }
}

/** The runs on SHORT through gh: commitRuns on its full sha when git here knows it, else the latest. */
export async function ghRuns(short: string): Promise<CiRun[] | null> {
  const { commitRuns, listRuns, realIo } = await ciClient();
  const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${short}^{commit}`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const full = r.status === 0 ? r.stdout.trim() : "";
  return full ? commitRuns(realIo(), full) : listRuns(realIo(), []);
}
