#!/usr/bin/env node
// coordinator: the coordinator's threads in flight, as notes on the hub (agent-roles).
//
//   coordinator [--json]        first line `coordinator: live` or `coordinator: none` (a live
//                               session record named `coordinator`, kind `coordinator`:
//                               coordinatorLive); then each open note: its id, age and text.
//                               --json: { live, notes } (notes null with no hub)
//   coordinator note <text…>    files one note (at most 500 characters) and prints its id
//   coordinator done <id>…      removes those notes; says how many
//
// The notes are the hub's rows only (loops/hub-ops.mjs notes.*, through loops/hub.mjs
// hubCall): no local file, no cache, no fallback. The project is the name this checkout's
// messages are addressed by (loops/message.mjs gather's `self`: peers.mjs storeNameOf). With
// no hub URL (live-backend.mjs hubEnv) the bare command prints its first line and `notes: no
// hub configured`, and `note` and `done` exit 1 saying the coordinator needs the hub. A hub
// that can't serve (HubDown, HubOld: one below the notes migration names the migrate
// command) prints its error and exits 1, nothing written.
//
// prd.sh passes --main (the main checkout); the records are RISA_SESSIONS_DIR's, else its
// .loops/.sessions.
import { join } from "node:path";
import { span } from "./asks.mjs";
import { loadConfigOrExit, toolCmd } from "./config.mjs";
import { HubDown, HubOld, redact } from "./hub-db.mjs";
import { hubCall } from "./hub.mjs";
import { isMain } from "./is-main.mjs";
import { hubEnv } from "./live-backend.mjs";
import { HUB_VAR } from "./machine.mjs";
import { storeNameOf } from "./peers.mjs";
import { isLive, processOf, readRecord, readRecords } from "./sessions.mjs";

/** The coordinator's record name and kind. */
export const COORDINATOR = "coordinator";

/**
 * Whether a coordinator is live: a live session record named `coordinator`, kind
 * `coordinator` (asks.mjs tenderLive's test). Pure.
 * @param {{ sessions?: { name: string, kind?: string, live: boolean }[] }} [facts]
 */
export const coordinatorLive = (facts = {}) =>
  (facts.sessions ?? []).some((s) => s.name === COORDINATOR && s.kind === COORDINATOR && s.live);

/**
 * The bare command's text: the live line, then each note (id, age, text), or `notes: none`,
 * or with NOTES null `notes: no hub configured`. Pure.
 * @param {boolean} live @param {{ id: number, text: string, at: string }[] | null} notes @param {number} now
 */
export function formatNotes(live, notes, now) {
  const head = `coordinator: ${live ? "live" : "none"}`;
  if (notes === null) return `${head}\nnotes: no hub configured`;
  if (!notes.length) return `${head}\nnotes: none`;
  return [head, ...notes.map((n) => `${n.id}  ${span(now - Date.parse(n.at))}  ${n.text}`)].join("\n");
}

/** The session facts of the records in DIR (name, kind, live). */
function sessionsIn(/** @type {string} */ dir) {
  const now = Date.now();
  try {
    return readRecords(dir).map(({ name, record }) => ({
      name,
      kind: record.kind,
      live: isLive(record, record.ended || !record.pid ? null : processOf(record.pid, now), now),
    }));
  } catch {
    return []; // an unreadable sessions folder: none live
  }
}

/**
 * Whether a coordinator is live in the records folder DIR: coordinatorLive over its
 * `coordinator` record alone (one process lookup). The mailbox's one-reader test
 * (context.mjs's message hook, message.mjs's `messages --wait`); unreadable: none.
 * @param {string} dir @param {number} [now]
 */
export function coordinatorLiveIn(dir, now = Date.now()) {
  try {
    const record = readRecord(dir, COORDINATOR);
    if (!record) return false;
    const proc = record.ended || !record.pid ? null : processOf(record.pid, now);
    return coordinatorLive({
      sessions: [{ name: COORDINATOR, kind: record.kind, live: isLive(record, proc, now) }],
    });
  } catch {
    return false;
  }
}

const USAGE = `usage: ${toolCmd.prd} coordinator [--json] | note <text…> | done <id>…`;

/**
 * The CLI; returns the exit code.
 * @param {string[]} argv @param {NodeJS.ProcessEnv} [procEnv]
 */
export function main(argv, procEnv = process.env) {
  let mainDir = process.cwd();
  const args = [];
  for (let i = 0; i < argv.length; i++)
    if (argv[i] === "--main" && i + 1 < argv.length) mainDir = argv[++i];
    else args.push(argv[i]);
  const [sub, ...rest] = args;
  const env = hubEnv(procEnv);
  const url = String(env[HUB_VAR] ?? "");
  const project = () => storeNameOf(loadConfigOrExit("coordinator", { env: procEnv }).config);
  const call = (/** @type {string} */ op, /** @type {any} */ a) => hubCall(op, a, { env });
  const failed = (/** @type {unknown} */ e) => {
    const err = /** @type {Error} */ (e);
    const why = redact(err?.message ?? String(e));
    console.error(
      e instanceof HubDown || e instanceof HubOld
        ? `coordinator: the hub can't serve the notes (${err.name}): ${why}`
        : `coordinator: ${why}`,
    );
    return 1;
  };
  const needHub = () => {
    console.error(
      `coordinator: the coordinator needs the hub, and none is configured (hub.url or ${HUB_VAR})`,
    );
    return 1;
  };

  if (sub === "note") {
    const text = rest.join(" ").trim();
    if (!text) {
      console.error(USAGE);
      return 2;
    }
    if (!url) return needHub();
    try {
      console.log(`noted ${call("notes.add", { project: project(), text })}`);
      return 0;
    } catch (e) {
      return failed(e);
    }
  }
  if (sub === "done") {
    const ids = rest.map(Number);
    if (!rest.length || ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) {
      console.error(USAGE);
      return 2;
    }
    if (!url) return needHub();
    try {
      const n = call("notes.done", { project: project(), ids });
      console.log(n ? `removed ${n} of ${ids.length}` : `none removed: no open note ${ids.join(", ")}`);
      return 0;
    } catch (e) {
      return failed(e);
    }
  }
  const json = sub === "--json";
  if (args.length > (json ? 1 : 0)) {
    console.error(USAGE);
    return 2;
  }
  const sessionsDir = procEnv.RISA_SESSIONS_DIR || join(mainDir, ".loops", ".sessions");
  const live = coordinatorLive({ sessions: sessionsIn(sessionsDir) });
  let notes = null;
  if (url)
    try {
      notes = call("notes.list", { project: project() });
    } catch (e) {
      if (!json) console.log(formatNotes(live, [], Date.now()).split("\n")[0]);
      return failed(e);
    }
  console.log(json ? JSON.stringify({ live, notes }, null, 2) : formatNotes(live, notes, Date.now()));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
