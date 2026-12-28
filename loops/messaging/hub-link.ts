// A loop's own connection to the hub: opened when it is asked for, and after a loss again, with a growing wait.
import { HUB_VAR } from "../config/machine.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import type { Db, connect as connectHub } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";

/** The first and the longest wait after a lost connection, and the wait on a hub below the migration. */
const RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const OLD_HUB_MS = 60_000;
/** The seconds a hub call may take: far more than a take's own limit. */
const CALL_SECONDS = "20";

export type HubLink = {
  /** The connection there is, or null. */
  db(): Db | null;
  /** The connection, opened where there is none; READY is done with a new one first, and its failure closes it. */
  open(ready?: (db: Db) => Promise<unknown>): Promise<Db>;
  /** It serves: the next loss is waited for from the start again. */
  served(): void;
  /** After E: how long to wait before the next call, a lost connection closed; null where E is no fault of the hub's. */
  lost(e: unknown): Promise<number | null>;
  /** A failure to close is told, never thrown. */
  close(): Promise<void>;
};

export function hubLink({
  env,
  connect,
  log,
}: {
  env: NodeJS.ProcessEnv;
  connect: typeof connectHub;
  log: (line: string) => void;
}): HubLink {
  let hub: Db | null = null;
  let retryMs = RETRY_MS;
  const close = async () => {
    const db = hub;
    hub = null;
    try {
      await (db?.abort ?? db?.end)?.();
    } catch (e) {
      log(`the hub's connection didn't close: ${e instanceof Error ? e.message : e}`);
    }
  };
  return {
    db: () => hub,
    async open(ready) {
      if (hub) return hub;
      const url = String(hubEnv(env)[HUB_VAR] ?? "");
      const db = (hub = await connect(url, { env: { RISA_HUB_QUERY_SECS: CALL_SECONDS, ...env } }));
      try {
        await ready?.(db);
      } catch (e) {
        await close();
        throw e;
      }
      return db;
    },
    served: () => void (retryMs = RETRY_MS),
    async lost(e) {
      if (e instanceof HubOld) return OLD_HUB_MS;
      if (!(e instanceof HubDown)) return null;
      await close();
      const wait = retryMs;
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      return wait;
    },
    close,
  };
}
