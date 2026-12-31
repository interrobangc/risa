// The pictures of phone chat's messages (message-pictures, RISA-6059): the courier's third loop. Before a message may
// be taken its pictures are fetched from the hub and saved here (picture-files.ts), as a session's hook waits too
// short a time for its mail to fetch one meanwhile. It has a hub connection of its own, on which a send with pictures
// goes too: neither may hold up a take.
//
// The hub's failures are waited out, as the picture is still there; it comes in pieces, so a slow line gets it too.
// A picture is lost where the hub has it no more, its bytes aren't the signed ones, or it can't be saved: its message
// then goes on and says so. What is settled is kept in memory alone: a courier started again fetches again what waits.
import { HubDown } from "../store/hub-db.ts";
import type { Db, connect as connectHub } from "../store/hub-db.ts";
import type { ConsoleEnvelope } from "./console-envelope.ts";
import type { CourierOp } from "./courier.ts";
import type { QueuedRow, Standing } from "./hub-console.ts";
import { RETRY_MS, hubLink } from "./hub-link.ts";
import { PICTURE_ROOM, samePictures } from "./hub-pictures.ts";
import type { Bytes, Picture, Piece } from "./hub-pictures.ts";
import { savePicture } from "./picture-files.ts";

/** A message's pictures as they were fetched, and where each is; null: lost. */
export type Settled = { pictures: Picture[]; paths: (string | null)[] };

const lineOf = (n: number, path: string | null) =>
  path ? `Picture ${n + 1}: ${path}` : `Picture ${n + 1} was lost on the way and won't be sent again.`;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** M's text with a line for each of its pictures, GOT. One that isn't as M was signed with is lost. */
export function withPictures(m: ConsoleEnvelope, got: Settled | undefined): string {
  if (!m.pictures) return m.text;
  const isSigned = !!got && samePictures(got.pictures, m.pictures);
  const lines = m.pictures.map((_, n) => lineOf(n, (isSigned && got.paths[n]) || null));
  return [...(m.text.trim() ? [m.text] : []), ...lines].join("\n");
}

export type Pictures = {
  /** Fetch those of ROWS, and forget what isn't among QUEUED, the ids of all that waits. */
  want(rows: QueuedRow[], queued: string[]): void;
  /** The messages whose pictures are all here or lost, by id: a copy, which a later `want` leaves alone. */
  settled(): Map<string, Settled>;
  /** console.send of a message with pictures. */
  send(message: Record<string, unknown>): Promise<Standing>;
  /** Once the signal is given and no send is under way: resolves when the loop is over. */
  stop(): Promise<void>;
};

/**
 * Whether E, the database's answer to a call, says nothing of the call itself: it was cancelled (as a send that ran out
 * of time closes the connection they share), or the database was busy, out of room or stopping (SQLSTATE's classes).
 */
const isPassing = (e: unknown) => /^(08|40|53|55|57)/.test(String((e as { code?: unknown })?.code ?? ""));

export function startPictures({
  env,
  signal,
  log,
  connect,
  call: hubCall,
  nudge,
}: {
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  log: (line: string) => void;
  connect: typeof connectHub;
  call: (db: Db, op: CourierOp, args: any) => Promise<any>;
  /** A message was settled: the courier passes at once. */
  nudge: () => void;
}): Pictures {
  const link = hubLink({ env, connect, log });
  const settled = new Map<string, Settled>();
  let wanted: QueuedRow[] = [];
  let wakeUp = () => {};
  const isWanted = (row: QueuedRow) => wanted.some((r) => r.id === row.id);
  /** Nothing is left to fetch, and none failed. */
  let isIdle = false;
  /** Waits MS, or with none until there is something to fetch; the stop ends either. */
  async function rest(ms?: number) {
    if (signal.aborted) return;
    isIdle = ms === undefined;
    await new Promise<void>((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(resolve, ms);
      wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    isIdle = false;
  }
  signal.addEventListener("abort", () => {
    wakeUp();
    // A connection that isn't there yet is not waited for.
    if (!link.db()) void link.close();
  });

  /** The hub's fault last said: one that lasts is one line. */
  let told = "";
  /** The connection being opened: the loop and a send share it. */
  let opening: Promise<Db> | null = null;
  const open = () => (opening ??= link.open().finally(() => (opening = null)));

  const lost = (row: QueuedRow, n: number, e: unknown) => {
    log(`picture ${n + 1} of message ${row.id} is lost: ${why(e)}`);
    return null;
  };

  /** ROW's picture N as the hub has it, or null: it is lost. Throws only at the stop. */
  async function fetch(row: QueuedRow, n: number): Promise<Bytes | null> {
    const pieces: Bytes[] = [];
    for (let from = 0; ;) {
      let piece: Piece | null;
      let isAsked = false;
      try {
        const hub = await open();
        isAsked = true;
        piece = await hubCall(hub, "console.picture", { id: row.id, n, from });
      } catch (e) {
        if (signal.aborted) throw e;
        const wait = await link.lost(e);
        // The hub answered, with a fault of the call's own: the same one would fail again.
        if (wait === null && isAsked && !isPassing(e)) return lost(row, n, e);
        const line = `the pictures that wait can't be fetched: ${why(e)}`;
        if (line !== told) log(line);
        told = line;
        await rest(wait ?? RETRY_MS);
        // Cancelled, expired or its session gone meanwhile: the others' turn.
        if (!isWanted(row)) throw new Error("it is no longer wanted", { cause: e });
        continue;
      }
      link.served();
      told = "";
      if (!piece) return null;
      const got = Buffer.from(piece.data, "base64");
      pieces.push(got);
      from += got.length;
      // An empty one ends it too: its hash then tells that it isn't whole.
      if (from >= piece.size || !got.length) return Buffer.concat(pieces);
      if (signal.aborted) throw new HubDown("the courier is stopping");
    }
  }

  /** Where ROW's picture N is now, or null: it is lost. */
  async function settle(row: QueuedRow, n: number): Promise<string | null> {
    const bytes = await fetch(row, n);
    if (!bytes) return null;
    try {
      const path = savePicture(row.id, n, row.pictures[n] as Picture, bytes, env);
      if (`\n${lineOf(n, path)}`.length <= PICTURE_ROOM) return path;
      throw new Error(`its path is too long to be told: ${path}`);
    } catch (e) {
      return lost(row, n, e);
    }
  }

  async function run() {
    while (!signal.aborted) {
      const row = wanted.find((r) => !settled.has(r.id));
      if (!row) {
        await rest();
        continue;
      }
      const paths: (string | null)[] = [];
      try {
        for (let n = 0; n < row.pictures.length && !signal.aborted; n++) paths.push(await settle(row, n));
      } catch (e) {
        if (!isWanted(row)) continue;
        // The stop: what is left is fetched again by the next courier.
        if (!signal.aborted) log(`the pictures of message ${row.id} weren't fetched: ${why(e)}`);
        await rest(RETRY_MS);
        continue;
      }
      if (signal.aborted) return;
      settled.set(row.id, { pictures: row.pictures, paths });
      nudge();
    }
  }
  const done = run();

  return {
    want(rows, queued) {
      wanted = rows;
      for (const id of settled.keys()) if (!queued.includes(id)) settled.delete(id);
      if (isIdle && wanted.some((r) => !settled.has(r.id))) wakeUp();
    },
    settled: () => new Map(settled),
    async send(message) {
      try {
        return await hubCall(await open(), "console.send", message);
      } catch (e) {
        if (e instanceof HubDown) await link.lost(e);
        throw e;
      }
    },
    async stop() {
      await link.close();
      await done;
    },
  };
}
