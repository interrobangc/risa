// The dispatcher's readings and steps as a test calls them alone (RISA-5075): each handed what loops/dispatch.mjs
// hands the tick, from the same modules.
import { sendNotices } from "../commands/backlog-notices.ts";
import { send } from "../commands/message-send.ts";
import { signalReport } from "../commands/report-facts.ts";
import { commandLineArgs } from "../commands/route.ts";
import * as context from "../dispatch/dispatch-context.ts";
import * as facts from "../dispatch/facts.ts";
import type { Handed } from "../dispatch/handed.ts";
import * as work from "../dispatch/live-work.ts";
import { stepDoor } from "../dispatch/step-door.ts";
import type { StepDoor } from "../dispatch/step-door.ts";
import { takeRequest } from "../dispatch/step-requests.ts";
import type { StepFacts } from "../dispatch/step.ts";
import { readRecord } from "../sessions/record.ts";

export const HANDED: Handed = {
  send,
  sendNotices,
  signalReport,
  commandLineArgs: (line) => commandLineArgs(line),
};

type Table = Parameters<typeof context.commandUnder>[1];
export const runsPrdCommand = (args: string) => context.runsPrdCommand(args, HANDED.commandLineArgs);
export const commandUnder = (pid: number, table: Table) =>
  context.commandUnder(pid, table, HANDED.commandLineArgs);
export const busyUnder = (pid: number, table: Table) => work.busyUnder(pid, table, HANDED.commandLineArgs);

export const readBacklogOf = (main: string, how: { digest?: boolean; fetch?: boolean } = {}) =>
  facts.readBacklogOf(main, { ...how, sendNotices });
export const gather = (
  p: StepFacts["p"],
  env: NodeJS.ProcessEnv = process.env,
  how: Omit<Parameters<typeof facts.gather>[2], "sendNotices"> = {},
) => facts.gather(p, env, { ...how, sendNotices });

/** The session requests' step on P and G. RECHECK: what a session's record, read again, says of it. */
export function requestStep(
  p: StepFacts["p"],
  g: StepFacts["g"],
  {
    dryRun,
    env,
    out,
    starting,
    tell,
    recheck,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (line: string) => void;
    starting: string[];
    tell?: StepFacts["tell"];
    recheck?: (record: ReturnType<typeof readRecord>) => ReturnType<StepDoor["sessionState"]>;
  },
) {
  const door = stepDoor({ p, g, env, tell, handed: HANDED });
  const sessionState = recheck ? (s: string) => recheck(readRecord(p.sessions, s)) : door.sessionState;
  return takeRequest({ p, g, env }, dryRun, starting, { ...door, sessionState }, out);
}
