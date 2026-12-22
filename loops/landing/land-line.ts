// The landing line as landing uses it (RISA-4798): queueing's line (loops/queueing/door.ts) with
// what only landing knows filled in: whether there is a line, how its store is called, and the words
// for a hub that can't answer. land.sh reaches it through land-queue-cli.ts, risa ship directly.
//
// - queueLive({ config, store, env }): true exactly when the landing fence (land-fence.ts check)
//   would ask the hub of a prd/ branch: the config has an inbox store and its last fetched marker
//   lists `claims`; also true when RISA_LAND_QUEUE_FILE is set.
// - enter, hold, keepPlace, place, commit, leave, list: the door's, each taking { project, env,
//   call, live, config, store }: LIVE defaults to queueLive over CONFIG (else the one RISA_CONFIG
//   names) and STORE, CALL to defaultCall.
// - waitOut(call, { what, log, env, sleep, now }): CALL for a landing whose CI is green
//   (RISA-4339): while it fails to connect it is asked again every poll for hubWaitMs(env),
//   one LOG line when the wait starts and one when the hub is back; past the bound, the last
//   failure is thrown. The caller asks for the head again after it: a lease lapses meanwhile.
import * as line from "../queueing/door.ts";
import type { QueueOpts } from "../queueing/door.ts";
import { NOTE_MAX } from "../store/hub-ops.ts";
import { defaultHub } from "../store/live-backend.ts";
import { servedFromHub } from "../store/served.ts";
import { type RetryOpts, retryConnect } from "./hub-retry.ts";
import { LINE_RULES, noteText } from "./land-note.ts";

export { QueueDown, QueueRefused } from "../queueing/door.ts";

/** Whether the landing line is live for CONFIG: the file seam, else servedFromHub. */
export function queueLive(opts: { config?: Record<string, any>; store?: any; env?: NodeJS.ProcessEnv } = {}) {
  if ((opts.env ?? process.env).RISA_LAND_QUEUE_FILE) return true;
  return servedFromHub(opts);
}

/** The line over one JSON FILE, a test seam: only RISA_LAND_QUEUE_FILE selects it, and no doc, prompt or config names it. */
export const lineInFile = (file: string) =>
  line.fileCall(file, { ...LINE_RULES, note: (facts) => noteText({ ...facts, max: NOTE_MAX }) });

/** The call by default: the file seam when RISA_LAND_QUEUE_FILE is set, else the hub. */
export const defaultCall = (env: NodeJS.ProcessEnv = process.env) =>
  env.RISA_LAND_QUEUE_FILE ? lineInFile(env.RISA_LAND_QUEUE_FILE) : defaultHub(env);

/** The fence's line for a hub that can't answer. */
export const downLine = (project: string, e: unknown) =>
  `land: ${project}'s landing queue is on the hub, and the hub can't be asked (${
    e instanceof Error ? e.message : String(e)
  }): the landing waits for the hub; land again once it answers`;

/** How long a landing past its CI waits for a hub that doesn't answer, in minutes. */
export const HUB_WAIT_MINUTES = 20;

/** That wait in ms: RISA_LAND_HUB_WAIT minutes, else HUB_WAIT_MINUTES. */
export function hubWaitMs(env: NodeJS.ProcessEnv = process.env) {
  const m = Number(env.RISA_LAND_HUB_WAIT);
  return (env.RISA_LAND_HUB_WAIT && Number.isFinite(m) && m > 0 ? m : HUB_WAIT_MINUTES) * 60_000;
}

/** CALL, asked again on the poll while the hub can't be reached, up to hubWaitMs. */
export function waitOut(
  call: (op: string, args?: any) => any,
  {
    what = "land: the hub",
    log = (line: string) => void process.stderr.write(`${line}\n`),
    env = process.env,
    ...retry
  }: Omit<RetryOpts, "delays" | "budgetMs"> & { env?: NodeJS.ProcessEnv } = {},
): (op: string, args?: any) => any {
  const budgetMs = hubWaitMs(env);
  const every = line.pollMs(env);
  const delays = Array(Math.ceil(budgetMs / every)).fill(every / 1000);
  return (op, args) => {
    let failure = "";
    let waited = false;
    const ask = () => {
      const failed = (e: unknown): never => {
        failure = e instanceof Error ? e.message : String(e);
        throw e;
      };
      try {
        const r = call(op, args);
        return typeof r?.then === "function" ? r.then(undefined, failed) : r;
      } catch (e) {
        return failed(e);
      }
    };
    // retryConnect logs each retry: only the first is said.
    const first = () => {
      if (waited) return;
      waited = true;
      log(`${what} doesn't answer (${failure}): waiting for it, up to ${budgetMs / 60_000} min`);
    };
    const back = (r: any) => {
      if (waited) log(`${what} answers again: the landing carries on`);
      return r;
    };
    const r = retryConnect(ask, { ...retry, log: first, delays, budgetMs });
    return typeof r?.then === "function" ? r.then(back) : back(r);
  };
}

/** What a caller here gives: the project, and what it won't leave to the defaults. */
type LineOpts = Omit<QueueOpts, "live" | "call" | "down"> & {
  live?: boolean;
  call?: Function;
  config?: any;
  store?: any;
};

/** OPTS with landing's own filled in. */
const filled = <O extends LineOpts>({ config, store, ...opts }: O) => ({
  ...opts,
  live: opts.live ?? queueLive({ config, store, env: opts.env }),
  call: opts.call ?? defaultCall(opts.env),
  down: downLine,
});

/** The door's options for FN, with landing's own left optional. */
type Given<F extends (opts: any) => unknown> = Omit<Parameters<F>[0], keyof QueueOpts> & LineOpts;

/** Join and wait to be the head. */
export const enter = (opts: Given<typeof line.enter>) => line.enter(filled(opts));
/** Keep entry ID for as long as PID lives; then leave. */
export const hold = (opts: Given<typeof line.hold>) => line.hold(filled(opts));
/** The place entry ID keeps once it leaves the head on a conflict. */
export const keepPlace = (opts: Given<typeof line.keepPlace>) => line.keepPlace(filled(opts));
/** One renew: the entry's place. */
export const place = (opts: Given<typeof line.place>) => line.place(filled(opts));
/** The head begins its merge. */
export const commit = (opts: Given<typeof line.commit>) => line.commit(filled(opts));
/** Leave the line. */
export const leave = (opts: Given<typeof line.leave>) => line.leave(filled(opts));
/** The project's entries in queue order. */
export const list = (opts: LineOpts) => line.list(filled(opts));
