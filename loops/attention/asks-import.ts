// The move (fleet-state-3): a checkout's asks folder to the hub, once, at the user's word
// (`risa asks --move`). Nothing else starts a move.
//
// moveAsks(dir) refuses, storing nothing and leaving the folder unmarked: no hub configured;
// the hub down; the hub without the asks table (naming `risa db migrate`); this machine not
// the project's lead (fleet's lease) while the lead has not moved its asks (the
// operation's `{ wait: "home" }`, naming the lead). Else it takes the folder lock
// (asks-store.ts IMPORTING), then each unarchived ask's lock as it reads it, and sends the
// asks with the folder's highest number (archive included) in one `asks.import`; then writes
// the marker (`{ v: 1, project, at, renumbered, sent }`), lists the folder once more and
// sends any ask it did not send, or whose file changed since it read it (a changed one also
// as an `asks.update`), and only then lets go. A create or change of the files form waits
// on the folder lock and checks again once its write is its own (asks-store.ts), so
// nothing filed during the move is lost; a crash leaves a stale lock, taken over as an
// ask's is. The files stay, unread.
//
// A checkout whose project moved from another one sends nothing (RISA-5641): its files are set aside and it is
// marked (asks-aside.ts). One the hub holds an ask of, filed from this machine, is a move of its own cut short:
// finished as ever.
//
// On a marked folder it sends the strays (strayAsks: ask files written after the marker by a
// session on an older release, or left unsent by an interrupted move) under the same lock,
// under a free id, the marker keeping their ids and any renumbering. After a move it names what still runs an older release
// (restart): each waiting command (`ask --wait`, `asks --watch`, `tend --watch`) under the
// checkout's live sessions whose script is not this release's, and the watchdog job when it
// runs another release. It never holds for them.
//
// moveNote(dir) is what the dispatcher says (slice 6): `{ unmoved: true }` for an unmarked
// folder with a hub configured, `{ strays: [ids] }` for a marked one with strays, else null.
// Neither it nor strayAsks calls the hub.
//
// clearableAsks(dir) sorts a marked folder's sent ask files for deletion, and clearSentAsks(dir)
// deletes those the hub holds (fleet-state-3-5): see each. Neither lists the archive, the
// outage queue, the marker or a lock, and neither rewrites the marker.
import { realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StoreError } from "../store/private-store-read.ts";
import { storeFor as inboxStoreFor } from "../store/private-store-write.ts";
import { AskError } from "./ask-record.ts";
import { askIn, beginMove, movedElsewhere, setAside } from "./asks-aside.ts";
import type { Aside } from "./asks-aside.ts";
import {
  MOVE_WAIT_MS,
  RENUMBERED_MS,
  askFileIds,
  asksConfigOf,
  highestNumber,
  onHub,
  readAskFile,
  readMarker,
  takeAskLock,
  takeMoveLock,
  updateMarker,
  withAskLock,
  withSent,
} from "./asks-store.ts";
import { factsPaths, liveState, passProbe, readRecords } from "../sessions/door.ts";
import { leadOf, otherRelease } from "../fleet/door.ts";
import { inboxStore, storeNameOf, toolCmd } from "../config/config.ts";
import { MARKER_FILE, defaultHub, hubEnv, thisMachine } from "../store/live-backend.ts";
import { HUB_VAR } from "../config/machine.ts";
import { processTable } from "../shared/processes.ts";

export { unsentLine } from "./asks-aside.ts";

/** This release's loops folder: a script elsewhere is another release's. */
const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");

export type Renumbered = { from: string; to: string };
export type Restart =
  | { pid: number; ask: string | null; what: string; script: string; line: string }
  | { job: string; line: string };
export type MoveResult =
  | {
      moved: boolean;
      imported: number;
      renumbered: Renumbered[];
      strays: number;
      restart: Restart[];
      /** The checkout's own old asks, set aside unsent. */
      aside?: Aside;
    }
  | { refused: string };
export type ProcessTable = Map<number, { ppid: number; args: string }>;
export type MoveHooks = {
  afterLock?: () => void;
  afterFirstImport?: () => void;
  afterSecondListing?: () => void;
};
type Hub = (op: string, args?: any) => any;

/** Whether a hub is configured for ENV (RISA_HUB_URL, else the machine's hub.url). */
const hubConfigured = (env: NodeJS.ProcessEnv) => Boolean(hubEnv(env)[HUB_VAR]);

/** The refusal line for a hub error, or null for any other error. */
function hubRefusal(e: unknown) {
  const name = (e as any)?.name;
  if (name === "HubDown") return `the hub can't be reached (${(e as Error).message})`;
  if (name === "HubOld") return `the hub has no asks table yet: run ${toolCmd.prd} db migrate`;
  return null;
}

/**
 * Whether this machine leads PROJECT (fleet's lease): true when the config has no store, no lease is in
 * use or nobody holds it (the operation then lets only the first move keep clashing ids). The first move
 * of a project's asks is its lead's.
 */
function homeHere(
  config: Record<string, any>,
  project: string,
  env: NodeJS.ProcessEnv,
  hub?: Hub,
): { home: boolean; machine: string | null } {
  const store = inboxStore(config);
  if (!store) return { home: true, machine: null };
  const st = inboxStoreFor(store.repo, { env });
  // A fetch first (strict: a store that can't be reached refuses the move): whether a lease is in use is the
  // store's marker, and a user's one command reads it fresh.
  st.readMany([MARKER_FILE], { fetch: true, strict: true });
  const holder = leadOf(project, { store: st, env, hub });
  return { home: !holder || holder === thisMachine(env), machine: holder };
}

/**
 * The unarchived ask files in the marked folder DIR not yet sent (the marker keeps the sent
 * ids): one written after the move, and one an interrupted move left unsent, whenever it was
 * written (RISA-1806). A marker with no sent list keeps only those written after its `at`.
 * None for an unmarked folder.
 */
export function strayAsks(dir: string): string[] {
  const marker = readMarker(dir);
  if (!marker) return [];
  const at = Date.parse(marker.at ?? "");
  const listed = Array.isArray(marker.sent);
  const sent = new Set(listed ? marker.sent : []);
  return askFileIds(dir).filter((id) => {
    if (sent.has(id)) return false;
    const f = readAskFile(dir, id);
    return f !== null && (listed || Number.isNaN(at) || f.mtimeMs >= at);
  });
}

/**
 * What the dispatcher says of DIR: `{ unmoved: true }` unmarked with a hub configured,
 * `{ strays: [ids] }` marked with strays, else null. Calls no hub.
 */
export function moveNote(
  dir: string,
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
): { unmoved: true } | { strays: string[] } | null {
  if (onHub(dir)) {
    const strays = strayAsks(dir);
    return strays.length ? { strays } : null;
  }
  return hubConfigured(env) ? { unmoved: true } : null;
}

const realOr = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

// The tender (sessions/tend.ts) or ask (commands/ask-front.ts), or an older release's waiter (asks/ask.ts,
// or either's flat .mjs name), after an optional folder.
const SCRIPT =
  /(?:^|\s)(\S*\/)?(ask\.mjs|tend\.mjs|sessions\/tend\.ts|asks\/ask\.ts|commands\/ask-front\.ts)(?=\s|$)/;
const word = (w: string) => new RegExp(`(?:^|\\s)${w}(?=\\s|$)`);

/**
 * The waiting command ARGS runs (its script as matched, what, the ask it waits on, and its
 * release's loops/ folder: the folder before sessions/ for sessions/tend.ts, before commands/ or
 * asks/ for ask's, the script's own otherwise; null when the script names no folder), or null.
 */
function waitOf(args: string) {
  const m = SCRIPT.exec(args);
  if (!m) return null;
  const script = `${m[1] ?? ""}${m[2]}`;
  const loops = m[1] ? dirname(`${m[1]}x`) : null;
  const rest = args.slice(m.index + m[0].length);
  if (/ask(?:-front)?\.(?:mjs|ts)$/.test(m[2])) {
    const w = /(?:^|\s)--wait\s+(a\d+)(?=\s|$)/.exec(rest);
    if (w) return { script, loops, what: `ask --wait ${w[1]}`, ask: w[1] };
    if (word("asks").test(rest) && word("--watch").test(rest))
      return { script, loops, what: "asks --watch", ask: null };
    return null;
  }
  return word("--watch").test(rest) ? { script, loops, what: "tend --watch", ask: null } : null;
}

/** The pids of the live sessions recorded for DIR's checkout (factsPaths' sessions folder); a headless session the daemon moved gives its new pid (RISA-3355). */
function liveSessionPids(dir: string, env: NodeJS.ProcessEnv) {
  const now = Date.now();
  try {
    const records = readRecords(factsPaths(dir, env).sessionsDir);
    const probe = passProbe(records, now);
    return records
      .map(({ record }: { record: any }) => liveState(record, { now, probe }))
      .flatMap((s: any) => (s.state === "live" ? [s.pid] : []));
  } catch {
    return [];
  }
}

/**
 * What still runs an older release after a move of DIR: each waiting command under the
 * checkout's live sessions whose release's loops/ folder is another's (TABLE: the process table,
 * read when a session is live), and the watchdog job when JOBRELEASE (the prd.sh it runs,
 * null for none) is another release's.
 */
export function restartList(
  dir: string,
  {
    env,
    table,
    jobRelease,
  }: { env: NodeJS.ProcessEnv; table?: ProcessTable; jobRelease?: () => string | null },
): Restart[] {
  const out: Restart[] = [];
  const live = liveSessionPids(dir, env);
  if (live.length) {
    let t = table;
    if (!t)
      try {
        t = processTable();
      } catch {
        t = new Map(); // no ps: no waits seen
      }
    const children = new Map<number, number[]>();
    for (const [p, row] of t) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
    const seen = new Set(live);
    const todo = live.flatMap((p: number) => children.get(p) ?? []);
    const own = realOr(LOOPS);
    while (todo.length) {
      const p = todo.pop() as number;
      if (seen.has(p)) continue;
      seen.add(p);
      todo.push(...(children.get(p) ?? []));
      const found = waitOf(t.get(p)?.args ?? "");
      // Another release: the release's loops/ folder (not the script's own) is not ours.
      if (!found?.loops || realOr(found.loops) === own) continue;
      const { loops: _, ...w } = found;
      out.push({
        pid: p,
        ...w,
        line: `restart pid ${p} (${w.what}): it runs another release (${w.script}) and reads the files, never the hub`,
      });
    }
    out.sort((a, b) => (a as any).pid - (b as any).pid);
  }
  const runs = (
    jobRelease ??
    (() => {
      const r = otherRelease({ env });
      return r ? (r.runs ?? r.file) : null;
    })
  )();
  if (runs && realOr(runs) !== realOr(join(LOOPS, "prd.sh")))
    out.push({
      job: runs,
      line: `the watchdog job runs another release (${runs}), which would file asks in files: ${toolCmd.prd} autostart install`,
    });
  return out;
}

/**
 * Move the asks folder DIR to the hub, or send a marked folder's strays. Synchronous.
 * home: whether this machine leads the project (default: leadOf names it, or nobody leads);
 * now: the marker's `at` (default: when it is written); table, jobRelease: restartList's;
 * hooks: test hooks after the folder lock, the first import and the second listing.
 */
export function moveAsks(
  dir: string,
  {
    env = process.env,
    hub,
    home,
    now,
    table,
    jobRelease,
    hooks = {},
  }: {
    env?: NodeJS.ProcessEnv;
    hub?: Hub;
    home?: boolean;
    now?: number;
    table?: ProcessTable;
    jobRelease?: () => string | null;
    hooks?: MoveHooks;
  } = {},
): MoveResult {
  if (!hub && !hubConfigured(env)) return { refused: "no hub is configured: the asks stay in files" };
  const call = hub ?? defaultHub(env);
  const config = asksConfigOf(dir, env);
  const project = storeNameOf(config);
  const machine = thisMachine(env);
  const restart = () => restartList(dir, { env, table, jobRelease });
  const state = { marked: false };
  let began: ReturnType<typeof beginMove> | null = null;
  try {
    if (onHub(dir)) return moveStrays(dir, { call, project, machine, restart });
    began = beginMove(dir);
    let homeMachine: string | null = null;
    if (home === undefined) {
      try {
        ({ home, machine: homeMachine } = homeHere(config, project, env, hub));
      } catch (e) {
        if (!(e instanceof StoreError)) throw e;
        return { refused: `the store can't be read for the project's lead (${e.message})` };
      }
    }
    const again = cutShort(dir, { project, machine, call });
    const moved =
      movedElsewhere(project, call) && !again
        ? null
        : moveFolder(dir, {
            first: !again,
            call,
            project,
            machine,
            home: Boolean(home),
            homeMachine,
            now,
            hooks,
            state,
            restart,
          });
    if (moved) return moved;
    const aside = setAside(dir, began.old, { project, env, hub, waitMs: MOVE_WAIT_MS });
    return { moved: true, imported: 0, renumbered: [], strays: 0, restart: restart(), aside };
  } catch (e) {
    const why = hubRefusal(e) ?? (e instanceof AskError ? e.message : null);
    if (!why) throw e;
    return {
      refused: state.marked ? `${why}; the folder is on the hub already: run it again to send the rest` : why,
    };
  } finally {
    began?.over(onHub(dir));
  }
}

/**
 * Whether a move of DIR was cut short once the hub had its asks: it holds one of them, sent from MACHINE. One sent
 * from another is a copy of this folder that moved there.
 */
function cutShort(
  dir: string,
  { project, machine, call }: { project: string; machine: string; call: Hub },
): boolean {
  const own = askFileIds(dir).flatMap((id) => {
    const read = askIn(dir, id);
    return read && "ask" in read ? [read.ask] : [];
  });
  if (!own.length) return false;
  const rows: any[] = call("asks.list", { project, archived: true }) ?? [];
  return own.some((ask) => ask.askedAt && rows.some((row) => row.machine === machine && sameAsk(row, ask)));
}

/**
 * The move of the unmarked folder DIR, under its folder lock and each ask's. FIRST: no move of it was cut short, so
 * the hub takes it only as the project's first; null, nothing sent, once another checkout's was.
 */
function moveFolder(
  dir: string,
  {
    first: isFirst,
    call,
    project,
    machine,
    home,
    homeMachine,
    now,
    hooks,
    state,
    restart,
  }: {
    first: boolean;
    call: Hub;
    project: string;
    machine: string;
    home: boolean;
    homeMachine: string | null;
    now?: number;
    hooks: MoveHooks;
    state: { marked: boolean };
    restart: () => Restart[];
  },
): MoveResult | null {
  const release = takeMoveLock(dir);
  const held = new Map<string, () => void>();
  const hold = (id: string) => {
    if (!held.has(id)) held.set(id, takeAskLock(dir, id, { waitMs: MOVE_WAIT_MS }));
  };
  try {
    hooks.afterLock?.();
    /** The text each sent ask's file had. */
    const sent = new Map<string, string>();
    const asks = [];
    for (const id of askFileIds(dir)) {
      hold(id);
      const f = readAskFile(dir, id);
      if (!f) continue; // archived meanwhile
      sent.set(id, f.text);
      asks.push(f.ask);
    }
    const first = call("asks.import", {
      project,
      machine,
      home,
      asks,
      highest: highestNumber(dir),
      first: isFirst,
    });
    if (first?.wait === "moved") return null;
    if (first?.wait)
      return {
        refused: `this machine is not ${project}'s lead: move the asks on ${homeMachine ?? "the machine that leads it"} first`,
      };
    hooks.afterFirstImport?.();
    const renumbered: Renumbered[] = [...(first.renumbered ?? [])];
    const at = new Date(now ?? Date.now()).toISOString();
    updateMarker(dir, () => ({ v: 1, project, at, renumbered, sent: [...sent.keys()] }));
    state.marked = true;

    // The second listing: what a create linked after the first, or a change wrote since.
    const missed = [];
    const changed = [];
    for (const id of askFileIds(dir)) {
      hold(id);
      const f = readAskFile(dir, id);
      if (!f) continue;
      if (!sent.has(id)) missed.push(f.ask);
      else if (sent.get(id) !== f.text) changed.push(f.ask);
      sent.set(id, f.text);
    }
    hooks.afterSecondListing?.();
    let imported = first.imported ?? 0;
    if (missed.length || changed.length) {
      const second = call("asks.import", {
        project,
        machine,
        home: true,
        asks: [...missed, ...changed],
        highest: 0,
      });
      imported += second.imported ?? 0;
      for (const r of second.renumbered ?? [])
        if (!renumbered.some((x) => x.from === r.from)) renumbered.push(r);
      for (const ask of changed) {
        const to = renumbered.find((r) => r.from === ask.id)?.to ?? ask.id;
        const row = call("asks.get", { project, id: to });
        if (row && !row.archived)
          call("asks.update", { project, id: to, rev: row.rev, ask: { ...ask, id: to } });
      }
      updateMarker(dir, (m) => withSent(m, [...sent.keys()], second.renumbered ?? []));
    }
    return { moved: true, imported, renumbered, strays: 0, restart: restart() };
  } finally {
    for (const r of held.values()) r();
    release();
  }
}

/**
 * The strays of the marked folder DIR sent under its folder lock, under a free id.
 */
function moveStrays(
  dir: string,
  {
    call,
    project,
    machine,
    restart,
  }: { call: Hub; project: string; machine: string; restart: () => Restart[] },
): MoveResult {
  const release = takeMoveLock(dir);
  const held: (() => void)[] = [];
  try {
    const ids: string[] = [];
    const asks = [];
    for (const id of strayAsks(dir)) {
      held.push(takeAskLock(dir, id, { waitMs: MOVE_WAIT_MS }));
      const f = readAskFile(dir, id);
      if (!f) continue;
      ids.push(id);
      asks.push(f.ask);
    }
    if (!asks.length) return { moved: false, imported: 0, renumbered: [], strays: 0, restart: [] };
    const r = call("asks.import", { project, machine, home: true, asks, highest: 0 });
    const renumbered = r.renumbered ?? [];
    updateMarker(dir, (m) => withSent(m, ids, renumbered));
    return { moved: false, imported: r.imported ?? 0, renumbered, strays: ids.length, restart: restart() };
  } finally {
    for (const r of held) r();
    release();
  }
}

/** How long the delete of sent files waits for the move's folder lock before calling it a move. */
const CLEAR_LOCK_WAIT_MS = 1000;

/** The send time (ms) of the sent id ID in MARKER: its `sentAt` when recorded, else AT. */
function sentTime(marker: any, id: string, at: number) {
  const t = Date.parse(marker?.sentAt?.[id] ?? "");
  return Number.isNaN(t) ? at : t;
}

/**
 * The sent ask files of the asks folder DIR that may be deleted (`go`: last written at or
 * before their send time) and those kept (`kept`: written after it), at NOW. All empty
 * unless DIR is marked moved, the marker's `at` is readable and more than RENUMBERED_MS past,
 * and no stray waits (strayAsks). Only the folder's own `a<n>.json` files whose ids the marker
 * lists as sent are sorted. Calls no hub.
 */
export function clearableAsks(
  dir: string,
  { now = Date.now() }: { now?: number } = {},
): { at: string | null; go: string[]; kept: string[] } {
  const none = { at: null, go: [], kept: [] };
  if (!onHub(dir)) return none;
  const marker = readMarker(dir);
  const at = Date.parse(marker?.at ?? "");
  if (Number.isNaN(at) || now - at <= RENUMBERED_MS || strayAsks(dir).length) return none;
  const sent = new Set(Array.isArray(marker.sent) ? marker.sent : []);
  const go: string[] = [];
  const kept: string[] = [];
  for (const id of askFileIds(dir)) {
    if (!sent.has(id)) continue;
    const f = readAskFile(dir, id);
    if (!f) continue;
    (Math.floor(f.mtimeMs) <= sentTime(marker, id, at) ? go : kept).push(id);
  }
  return { at: marker.at, go, kept };
}

/** Whether the hub's ask ROW is the same ask as the file's ASK (asks.import's test). */
const sameAsk = (row: any, ask: any) =>
  Boolean(row) &&
  (row.ask?.askedAt ?? null) === (ask?.askedAt ?? null) &&
  (row.ask?.session ?? null) === (ask?.session ?? null);

/**
 * Delete the sent ask files of the asks folder DIR that clearableAsks lets go and whose ask the
 * hub holds, under the move's folder lock (a dead holder's taken over; a live one: nothing
 * deleted, `moving: true`). The project's asks are read from the hub once, archived included;
 * a file goes only when the hub's row under its number (for one the marker lists as renumbered,
 * under its new number only) has the file's askedAt and session, and, under the ask's own lock,
 * the file was still last written by its send time. A file whose ask the hub lacks, or written
 * after its send time, is returned in `kept`. The hub down or behind: nothing deleted,
 * `hub: "down"`.
 */
export function clearSentAsks(
  dir: string,
  { now = Date.now(), env = process.env, hub }: { now?: number; env?: NodeJS.ProcessEnv; hub?: Hub } = {},
): { deleted: number; kept: string[]; moving?: true; hub?: "down" } {
  if (!onHub(dir)) return { deleted: 0, kept: [] };
  let release;
  try {
    release = takeMoveLock(dir, { waitMs: CLEAR_LOCK_WAIT_MS });
  } catch (e) {
    if (e instanceof AskError) return { deleted: 0, kept: [], moving: true };
    throw e;
  }
  try {
    const { go, kept } = clearableAsks(dir, { now });
    if (!go.length) return { deleted: 0, kept };
    const project = storeNameOf(asksConfigOf(dir, env));
    let rows: any[];
    try {
      rows = (hub ?? defaultHub(env))("asks.list", { project, archived: true }) ?? [];
    } catch (e) {
      if (hubRefusal(e)) return { deleted: 0, kept, hub: "down" };
      throw e;
    }
    const byId = new Map(rows.map((r) => [r?.ask?.id, r]));
    const marker = readMarker(dir);
    const at = Date.parse(marker?.at ?? "");
    const renumbered = Array.isArray(marker?.renumbered) ? marker.renumbered : [];
    let deleted = 0;
    const left = [...kept];
    for (const id of go) {
      const to = renumbered.find((r: any) => r?.from === id)?.to ?? id;
      try {
        const done = withAskLock(dir, id, () => {
          const f = readAskFile(dir, id);
          if (!f) return "gone";
          if (!sameAsk(byId.get(to), f.ask) || Math.floor(f.mtimeMs) > sentTime(marker, id, at))
            return "kept";
          rmSync(join(dir, `${id}.json`));
          return "deleted";
        });
        if (done === "deleted") deleted++;
        else if (done === "kept") left.push(id);
      } catch (e) {
        if (!(e instanceof AskError)) throw e; // busy: left for the next run
      }
    }
    return { deleted, kept: left.sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))) };
  } finally {
    release();
  }
}
