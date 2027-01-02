// A loop's own connection to the hub: opened when it is asked for, and after a loss again, with a growing wait.
import { HUB_VAR } from "../config/machine.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import type { Db, connect as connectHub } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";

/** The first and the longest wait after a lost connection, and the wait on a hub below the migration. */
export const RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const OLD_HUB_MS = 60_000;
/** The seconds a hub call may take: far more than a take's own limit. */
const CALL_SECONDS = 20;

/** A wait that doubles each time it is asked for, until it is reset. */
export function backoff() {
  let ms = RETRY_MS;
  return {
    next() {
      const wait = ms;
      ms = Math.min(ms * 2, MAX_RETRY_MS);
      return wait;
    },
    reset: () => void (ms = RETRY_MS),
  };
}

export type HubLink = {
  /** The connection there is, or null. */
  db(): Db | null;
  /** The connection, opened where there is none; READY is done with a new one first, and its failure closes it. */
  open(ready?: (db: Db) => Promise<unknown>): Promise<Db>;
  /** It serves: the next loss is waited for from the start again. */
  served(): void;
  /** After E: how long to wait before the next call, a lost connection closed; null where E is no fault of the hub's. */
  lost(e: unknown): Promise<number | null>;
  /** An open under way ends at once, with HubDown, and its connection is closed if it comes. A failure to close is told, never thrown. */
  close(): Promise<void>;
};

export function hubLink({
  env,
  connect,
  log,
  seconds = 0,
}: {
  env: NodeJS.ProcessEnv;
  connect: typeof connectHub;
  log: (line: string) => void;
  /** The least a call may take, whatever ENV says. */
  seconds?: number;
}): HubLink {
  let hub: Db | null = null;
  const retry = backoff();
  /** Ends the open under way. */
  let giveUp: (() => void) | null = null;
  const shut = async (db: Db | null) => {
    try {
      await (db?.abort ?? db?.end)?.();
    } catch (e) {
      log(`the hub's connection didn't close: ${e instanceof Error ? e.message : e}`);
    }
  };
  const close = async () => {
    giveUp?.();
    const db = hub;
    hub = null;
    await shut(db);
  };
  /** A new connection, unless it is given up before it is there. */
  const dial = async () => {
    const url = String(hubEnv(env)[HUB_VAR] ?? "");
    const limit = Math.max(seconds, Number(env.RISA_HUB_QUERY_SECS) || CALL_SECONDS);
    const opening = connect(url, { env: { ...env, RISA_HUB_QUERY_SECS: String(limit) } });
    let isLeft = false;
    const left = new Promise<never>((_, fail) => {
      giveUp = () => {
        isLeft = true;
        fail(new HubDown("the connection was given up while it opened"));
      };
    });
    // One that fails says so to the race alone.
    opening.then(
      (db) => void (isLeft && shut(db)),
      () => {},
    );
    try {
      return await Promise.race([opening, left]);
    } finally {
      giveUp = null;
    }
  };
  return {
    db: () => hub,
    async open(ready) {
      if (hub) return hub;
      const db = (hub = await dial());
      try {
        await ready?.(db);
      } catch (e) {
        await close();
        throw e;
      }
      return db;
    },
    served: retry.reset,
    async lost(e) {
      if (e instanceof HubOld) return OLD_HUB_MS;
      if (!(e instanceof HubDown)) return null;
      await close();
      return retry.next();
    },
    close,
  };
}
