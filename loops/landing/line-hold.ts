// A ship's place in the landing line, kept by a process of its own (landing-queue-2, RISA-4851).
//
// - startHold(id, { project, env, ship }): the hold child (land-queue-cli.ts hold) renewing entry ID
//   for as long as this process lives, and with SHIP ({ dir, version }) for as long after as a hook of
//   that ship does, which its lock in DIR names: a process of its own, since a caller's synchronous git calls would
//   starve a timer here. It leads a process group, so a stop that kills it kills its hub call too.
// - running(child): whether CHILD has not ended, as far as this process has heard; turn() first lets
//   an exit that synchronous calls held back be heard.
// - stopHold(child): ends it and waits for its end; it never leaves the line for its entry.
// - holdLine({ project, branch, ship, settled, call, env, log, warn }): the line held for a whole ship.
//   Waits to be the head, then commits, so not even a hot landing passes it, starts the hold child, and
//   awaits SETTLED (ship-settle.ts), each time it takes the line. A line that can't be taken throws
//   QueueDown or QueueRefused. Answers:
//     id()     the entry's id
//     again()  between two phases: an entry lost since (this machine slept past its lease) is taken
//              again; failing that is a WARN line, never a stop
//     end()    stops the child and leaves the line
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { thisMachine } from "../store/live-backend.ts";
import { withRetry } from "./hub-retry.ts";
import { QueueDown, QueueRefused, commit, defaultCall, enter, leave, place } from "./land-line.ts";

type Child = ReturnType<typeof spawn>;

/** A ship's folder of records, whose lock names it and its running hook, and its version. */
type Ship = { dir: string; version: string };

/** How often a ship takes the line again after losing its head before it could begin. */
const RETAKES = 5;

/** Whether PID is a live process (one we may not signal is live too). */
export const pidAlive = (pid: number) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const HOLD_CLI = fileURLToPath(new URL("./land-queue-cli.ts", import.meta.url));

/** The hold child for entry ID. */
export function startHold(
  id: number,
  { project, env, ship }: { project: string; env: NodeJS.ProcessEnv; ship?: Ship },
): Child {
  const orphan = ship ? ["--ships", ship.dir, "--version", ship.version] : [];
  const child = spawn(
    process.execPath,
    [HOLD_CLI, "hold", "--id", String(id), "--pid", String(process.pid), "--project", project, ...orphan],
    { env, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
  child.on("error", (e: Error) => console.error(`ship: the landing line's hold didn't start: ${e.message}`));
  return child;
}

const sleepMs = (ms: number) =>
  new Promise((r) => (setTimeout(r, ms) as unknown as { unref(): void }).unref());

/** Whether CHILD has not ended (as far as this process has heard). */
export const running = (child: Child | null) =>
  Boolean(child && child.pid && child.exitCode === null && child.signalCode === null);

/** One turn of the event loop: a child's exit the synchronous git calls held back is heard. */
export const turn = () => new Promise((r) => (globalThis as any).setImmediate(r));

/**
 * Stop the hold child CHILD and wait for its end: SIGTERM ends it between two renewals; one
 * still renewing 5 s on is killed with its process group, so its hub call (a child of its own,
 * loops/store/hub.ts) never renews after its owner's leave: on a PGlite hub that call's
 * close wrote the left entry back (RISA-1745).
 */
export async function stopHold(child: Child | null) {
  if (!running(child)) return;
  const c = child as Child;
  const ended = new Promise((r) => c.once("exit", r));
  c.kill("SIGTERM");
  const late = await Promise.race([ended.then(() => false), sleepMs(5_000).then(() => true)]);
  if (late) {
    try {
      process.kill(-(c.pid as number), "SIGKILL");
    } catch {
      c.kill("SIGKILL");
    }
    await ended;
  }
}

/** Whether E, or a cause under it, is a hub older than this release needs: its migration is the ship's own work. */
export function hubTooOld(e: unknown): boolean {
  for (let at = e; at instanceof Error; at = at.cause) if (at.name === "HubOld") return true;
  return false;
}

/** Take PROJECT's landing line for BRANCH's ship and hold it. */
export async function holdLine({
  project,
  branch,
  ship,
  settled = async () => {},
  env = process.env,
  call = defaultCall(env),
  log = (line: string) => void process.stdout.write(`${line}\n`),
  warn = (line: string) => void process.stderr.write(`${line}\n`),
}: {
  project: string;
  branch: string;
  ship?: Ship;
  settled?: () => Promise<void>;
  env?: NodeJS.ProcessEnv;
  call?: Function;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}) {
  const ask = withRetry(call as (op: string, args?: any) => any, {
    what: "ship: the landing line's hub",
    log: warn,
  });
  const base = { project, env, call: ask, live: true };
  let id = 0;
  let child: Child | null = null;
  const take = async () => {
    for (let tries = 0; tries < RETAKES; tries++) {
      const got = await enter({
        ...base,
        branch,
        kind: "ship",
        machine: thisMachine(env),
        session: env.RISA_SESSION_NAME || null,
        log,
      });
      await turn();
      if (got.id !== id || !running(child)) {
        await stopHold(child);
        id = got.id as number;
        child = startHold(id, { project, env, ...(ship ? { ship } : {}) });
      }
      const r = await commit({ ...base, id });
      if (r.ok) return settled();
      log(`ship: ${branch} lost the landing line's head (${r.refused}): waiting for it again`);
    }
    throw new QueueRefused(`${branch} lost the landing line's head ${RETAKES} times`);
  };
  const end = async () => {
    await stopHold(child);
    if (!id) return;
    await leave({ ...base, id }).catch((e) =>
      warn(`ship: couldn't leave the landing line (its lease drops the entry): ${(e as Error).message}`),
    );
  };
  try {
    await take();
  } catch (e) {
    await end();
    throw e;
  }
  return {
    id: () => id,
    again: async () => {
      try {
        await turn();
        if (running(child) && (await place({ ...base, id })) === "head") return;
        log(`ship: ${branch} lost its place in the landing line: taking it again`);
        await take();
      } catch (e) {
        if (!(e instanceof QueueDown || e instanceof QueueRefused)) throw e;
        warn(`ship: the landing line can't be held again, the ship goes on: ${e.message}`);
      }
    },
    end,
  };
}
