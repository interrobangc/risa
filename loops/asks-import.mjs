// The move (fleet-state-3): a checkout's asks folder to the hub, once, at the user's word
// (`risa asks --move`). Nothing else starts a move.
//
// moveAsks(dir) refuses, storing nothing and leaving the folder unmarked: no hub configured;
// the hub down; the hub without the asks table (naming `risa db migrate`); the store's home
// claims unreadable; this machine not the project's home while home has not moved (the
// operation's `{ wait: "home" }`, naming the home machine). Else it takes the folder lock
// (asks-store.mjs IMPORTING), then each unarchived ask's lock as it reads it, and sends the
// asks with the folder's highest number (archive included) in one `asks.import`; then writes
// the marker (`{ v: 1, project, at, renumbered, sent }`), lists the folder once more and
// sends any ask it did not send, or whose file changed since it read it (a changed one also
// as an `asks.update`), and only then lets go. A create or change of the files form waits
// on the folder lock and checks again once its write is its own (asks-store.mjs), so
// nothing filed during the move is lost; a crash leaves a stale lock, taken over as an
// ask's is. The files stay, unread.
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
import { StoreError, storeFor as inboxStoreFor } from "../backlog/inbox-store.mjs";
import {
  AskError,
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
} from "./asks-store.mjs";
import { factsPaths } from "./asks.mjs";
import { otherRelease } from "./dispatch/autostart.ts";
import { inboxStore, storeNameOf, toolCmd } from "./config.mjs";
import { homeOf } from "./home.mjs";
import { defaultHub, hubEnv, thisMachine } from "./store/live-backend.mjs";
import { HUB_VAR } from "./machine.mjs";
import { liveState, processTable, readRecords } from "./sessions/sessions.mjs";

/** This release's loops folder: a script elsewhere is another release's. */
const LOOPS = dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {{ from: string, to: string }} Renumbered
 * @typedef {{ pid: number, ask: string | null, what: string, script: string, line: string }
 *   | { job: string, line: string }} Restart
 * @typedef {{ moved: boolean, imported: number, renumbered: Renumbered[], strays: number,
 *   restart: Restart[] } | { refused: string }} MoveResult
 * @typedef {Map<number, { ppid: number, args: string }>} ProcessTable
 * @typedef {{ afterLock?: () => void, afterFirstImport?: () => void,
 *   afterSecondListing?: () => void }} MoveHooks
 */

/** Whether a hub is configured for ENV (RISA_HUB_URL, else the machine's hub.url). */
const hubConfigured = (/** @type {NodeJS.ProcessEnv} */ env) => Boolean(hubEnv(env)[HUB_VAR]);

/** The refusal line for a hub error, or null for any other error. */
function hubRefusal(/** @type {unknown} */ e) {
  const name = /** @type {any} */ (e)?.name;
  if (name === "HubDown") return `the hub can't be reached (${/** @type {Error} */ (e).message})`;
  if (name === "HubOld") return `the hub has no asks table yet: run ${toolCmd.prd} db migrate`;
  return null;
}

/**
 * Whether this machine is PROJECT's home: true when the config has no store or the store has
 * no claim for it (the operation then lets only the first move keep clashing ids). Throws a
 * StoreError when the claims can't be read.
 * @param {Record<string, any>} config @param {string} project @param {NodeJS.ProcessEnv} env
 * @returns {{ home: boolean, machine: string | null }}
 */
function homeHere(config, project, env) {
  const store = inboxStore(config);
  if (!store) return { home: true, machine: null };
  const holder = homeOf(inboxStoreFor(store.repo, { env }), project);
  return { home: !holder || holder === thisMachine(env), machine: holder };
}

/**
 * The unarchived ask files in the marked folder DIR not yet sent (the marker keeps the sent
 * ids): one written after the move, and one an interrupted move left unsent, whenever it was
 * written (RISA-1806). A marker with no sent list keeps only those written after its `at`.
 * None for an unmarked folder.
 * @param {string} dir @returns {string[]}
 */
export function strayAsks(dir) {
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
 * @param {string} dir @param {{ env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ unmoved: true } | { strays: string[] } | null}
 */
export function moveNote(dir, { env = process.env } = {}) {
  if (onHub(dir)) {
    const strays = strayAsks(dir);
    return strays.length ? { strays } : null;
  }
  return hubConfigured(env) ? { unmoved: true } : null;
}

const realOr = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

// ask.mjs, tend.mjs, or the tender at its new path (sessions/tend.ts), after an optional folder.
const SCRIPT = /(?:^|\s)(\S*\/)?(ask\.mjs|tend\.mjs|sessions\/tend\.ts)(?=\s|$)/;
const word = (/** @type {string} */ w) => new RegExp(`(?:^|\\s)${w}(?=\\s|$)`);

/**
 * The waiting command ARGS runs (its script as matched, what, the ask it waits on, and its
 * release's loops/ folder: the folder before sessions/ for sessions/tend.ts, the script's own
 * otherwise; null when the script names no folder), or null.
 */
function waitOf(/** @type {string} */ args) {
  const m = SCRIPT.exec(args);
  if (!m) return null;
  const script = `${m[1] ?? ""}${m[2]}`;
  const loops = m[1] ? dirname(`${m[1]}x`) : null;
  const rest = args.slice(m.index + m[0].length);
  if (m[2] === "ask.mjs") {
    const w = /(?:^|\s)--wait\s+(a\d+)(?=\s|$)/.exec(rest);
    if (w) return { script, loops, what: `ask --wait ${w[1]}`, ask: w[1] };
    if (word("asks").test(rest) && word("--watch").test(rest))
      return { script, loops, what: "asks --watch", ask: null };
    return null;
  }
  return word("--watch").test(rest) ? { script, loops, what: "tend --watch", ask: null } : null;
}

/** The pids of the live sessions recorded for DIR's checkout (factsPaths' sessions folder); a headless session the daemon moved gives its new pid (RISA-3355). */
function liveSessionPids(/** @type {string} */ dir, /** @type {NodeJS.ProcessEnv} */ env) {
  const now = Date.now();
  try {
    return readRecords(factsPaths(dir, env).sessionsDir)
      .map(({ record }) => liveState(record, { now }))
      .flatMap((s) => (s.state === "live" ? [s.pid] : []));
  } catch {
    return [];
  }
}

/**
 * What still runs an older release after a move of DIR: each waiting command under the
 * checkout's live sessions whose release's loops/ folder is another's (TABLE: the process table,
 * read when a session is live), and the watchdog job when JOBRELEASE (the prd.sh it runs,
 * null for none) is another release's.
 * @param {string} dir
 * @param {{ env: NodeJS.ProcessEnv, table?: ProcessTable, jobRelease?: () => string | null }} opts
 * @returns {Restart[]}
 */
export function restartList(dir, { env, table, jobRelease }) {
  /** @type {Restart[]} */
  const out = [];
  const live = liveSessionPids(dir, env);
  if (live.length) {
    let t = table;
    if (!t)
      try {
        t = processTable();
      } catch {
        t = new Map(); // no ps: no waits seen
      }
    /** @type {Map<number, number[]>} */
    const children = new Map();
    for (const [p, row] of t) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
    const seen = new Set(live);
    const todo = live.flatMap((p) => children.get(p) ?? []);
    const own = realOr(LOOPS);
    while (todo.length) {
      const p = /** @type {number} */ (todo.pop());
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
    out.sort((a, b) => /** @type {any} */ (a).pid - /** @type {any} */ (b).pid);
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
 * @param {string} dir
 * @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any, home?: boolean,
 *   now?: number, table?: ProcessTable, jobRelease?: () => string | null, hooks?: MoveHooks }} [opts]
 *   home: whether this machine is the project's home (default: homeOf names it, or no claim);
 *   now: the marker's `at` (default: when it is written); table, jobRelease: restartList's;
 *   hooks: test hooks after the folder lock, the first import and the second listing.
 * @returns {MoveResult}
 */
export function moveAsks(dir, { env = process.env, hub, home, now, table, jobRelease, hooks = {} } = {}) {
  if (!hub && !hubConfigured(env)) return { refused: "no hub is configured: the asks stay in files" };
  const call = hub ?? defaultHub(env);
  const config = asksConfigOf(dir, env);
  const project = storeNameOf(config);
  const machine = thisMachine(env);
  const restart = () => restartList(dir, { env, table, jobRelease });
  const state = { marked: false };
  try {
    if (onHub(dir)) return moveStrays(dir, { call, project, machine, restart });
    /** @type {string | null} */
    let homeMachine = null;
    if (home === undefined) {
      try {
        ({ home, machine: homeMachine } = homeHere(config, project, env));
      } catch (e) {
        if (!(e instanceof StoreError)) throw e;
        return { refused: `the store's home claims can't be read (${e.message})` };
      }
    }
    return moveFolder(dir, {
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
  } catch (e) {
    const why = hubRefusal(e) ?? (e instanceof AskError ? e.message : null);
    if (!why) throw e;
    return {
      refused: state.marked ? `${why}; the folder is on the hub already: run it again to send the rest` : why,
    };
  }
}

/**
 * The move of the unmarked folder DIR, under its folder lock and each ask's.
 * @param {string} dir
 * @param {{ call: (op: string, args?: any) => any, project: string, machine: string, home: boolean,
 *   homeMachine: string | null, now?: number, hooks: MoveHooks, state: { marked: boolean },
 *   restart: () => Restart[] }} o
 * @returns {MoveResult}
 */
function moveFolder(dir, { call, project, machine, home, homeMachine, now, hooks, state, restart }) {
  const release = takeMoveLock(dir);
  /** @type {Map<string, () => void>} */
  const held = new Map();
  const hold = (/** @type {string} */ id) => {
    if (!held.has(id)) held.set(id, takeAskLock(dir, id, { waitMs: MOVE_WAIT_MS }));
  };
  try {
    hooks.afterLock?.();
    /** @type {Map<string, string>} the text each sent ask's file had */
    const sent = new Map();
    const asks = [];
    for (const id of askFileIds(dir)) {
      hold(id);
      const f = readAskFile(dir, id);
      if (!f) continue; // archived meanwhile
      sent.set(id, f.text);
      asks.push(f.ask);
    }
    const first = call("asks.import", { project, machine, home, asks, highest: highestNumber(dir) });
    if (first?.wait)
      return {
        refused: `this machine is not ${project}'s home: move the asks on ${homeMachine ?? "its home machine"} first`,
      };
    hooks.afterFirstImport?.();
    /** @type {Renumbered[]} */
    const renumbered = [...(first.renumbered ?? [])];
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
 * @param {string} dir
 * @param {{ call: (op: string, args?: any) => any, project: string, machine: string,
 *   restart: () => Restart[] }} o
 * @returns {MoveResult}
 */
function moveStrays(dir, { call, project, machine, restart }) {
  const release = takeMoveLock(dir);
  /** @type {(() => void)[]} */
  const held = [];
  try {
    const ids = [];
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
function sentTime(/** @type {any} */ marker, /** @type {string} */ id, /** @type {number} */ at) {
  const t = Date.parse(marker?.sentAt?.[id] ?? "");
  return Number.isNaN(t) ? at : t;
}

/**
 * The sent ask files of the asks folder DIR that may be deleted (`go`: last written at or
 * before their send time) and those kept (`kept`: written after it), at NOW. All empty
 * unless DIR is marked moved, the marker's `at` is readable and more than RENUMBERED_MS past,
 * and no stray waits (strayAsks). Only the folder's own `a<n>.json` files whose ids the marker
 * lists as sent are sorted. Calls no hub.
 * @param {string} dir @param {{ now?: number }} [opts]
 * @returns {{ at: string | null, go: string[], kept: string[] }}
 */
export function clearableAsks(dir, { now = Date.now() } = {}) {
  const none = { at: null, go: [], kept: [] };
  if (!onHub(dir)) return none;
  const marker = readMarker(dir);
  const at = Date.parse(marker?.at ?? "");
  if (Number.isNaN(at) || now - at <= RENUMBERED_MS || strayAsks(dir).length) return none;
  const sent = new Set(Array.isArray(marker.sent) ? marker.sent : []);
  /** @type {string[]} */
  const go = [];
  /** @type {string[]} */
  const kept = [];
  for (const id of askFileIds(dir)) {
    if (!sent.has(id)) continue;
    const f = readAskFile(dir, id);
    if (!f) continue;
    (Math.floor(f.mtimeMs) <= sentTime(marker, id, at) ? go : kept).push(id);
  }
  return { at: marker.at, go, kept };
}

/** Whether the hub's ask ROW is the same ask as the file's ASK (asks.import's test). */
const sameAsk = (/** @type {any} */ row, /** @type {any} */ ask) =>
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
 * @param {string} dir
 * @param {{ now?: number, env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} [opts]
 * @returns {{ deleted: number, kept: string[], moving?: true, hub?: "down" }}
 */
export function clearSentAsks(dir, { now = Date.now(), env = process.env, hub } = {}) {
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
    /** @type {any[]} */
    let rows;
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
      const to = renumbered.find((/** @type {any} */ r) => r?.from === id)?.to ?? id;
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
