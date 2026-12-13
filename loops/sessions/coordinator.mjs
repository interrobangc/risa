#!/usr/bin/env node
// coordinator: the coordinator's threads in flight, as notes on the hub (agent-roles).
//
//   coordinator [--notes|--json] first line `coordinator: live` or `coordinator: none` (a live
//                               session record named `coordinator`, kind `coordinator`:
//                               coordinatorLive); then the open notes' count (RISA-1962: most
//                               callers want only the live line). --notes: each open note, its
//                               id, age and text (the coordinator's start); a note written
//                               before the dispatcher log's last `resumed` line (read, never
//                               written) is marked history, not an order (RISA-2576).
//                               --json: { live, notes } with every note (notes null with no hub)
//   coordinator note <text…>    files one note (at most 500 characters) and prints its id
//   coordinator done <id>…      removes those notes; says how many
//
// The notes are the hub's rows only (loops/store/hub-ops.mjs notes.*, through loops/store/hub.mjs
// hubCall): no local file, no cache, no fallback. The project is the name this checkout's
// messages are addressed by (loops/asks/message.mjs gather's `self`: peers.mjs storeNameOf). With
// no hub URL (live-backend.mjs hubEnv) the bare command prints its first line and `notes: no
// hub configured`, and `note` and `done` exit 1 saying the coordinator needs the hub. A hub
// that can't serve (HubDown, HubOld: one below the notes migration names the migrate
// command) prints its error and exits 1, nothing written.
//
// prd.sh passes --main (the main checkout); the records are RISA_SESSIONS_DIR's, else its
// .loops/.sessions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { span } from "../asks/asks.mjs";
import { loadConfigOrExit, toolCmd } from "../config/config.mjs";
import { HubDown, HubOld, redact } from "../store/hub-db.mjs";
import { hubCall } from "../store/hub.mjs";
import { isMain } from "../shared/is-main.mjs";
import { hubEnv } from "../store/live-backend.mjs";
import { HUB_VAR } from "../config/machine.mjs";
import { storeNameOf } from "../fleet/peers.mjs";
import { readRecords, recordLive } from "./sessions.mjs";
import { COORDINATOR, backlogLiveIn, coordinatorLive, coordinatorLiveIn } from "./coordinator-live.mjs";

// The live test lives in coordinator-live.mjs (sessions.mjs alone), for the hook to load.
export { COORDINATOR, backlogLiveIn, coordinatorLive, coordinatorLiveIn };

/**
 * The dispatcher's log line for a pause the hub no longer holds (dispatch/dispatch-pause.ts writes
 * it). Here, not there: what the shell scripts start reaches no .ts.
 */
export const HUB_RESUMED = "resumed (the hub's pause is lifted)";

/**
 * The time (ms) of the last resume in the dispatcher log at LOG: `<stamp> resumed` (written on
 * `dispatch --resume`), or the line of a tick that found the hub's pause lifted
 * (HUB_RESUMED), first in its entry or indented under it, at the
 * entry's stamp; null with none or no log. Reads only.
 * @param {string} log
 */
export function lastResume(log) {
  let text;
  try {
    text = readFileSync(log, "utf8");
  } catch (e) {
    const err = /** @type {NodeJS.ErrnoException} */ (e);
    if (err.code !== "ENOENT") console.error(`coordinator: ${log} wasn't read: ${err.message}`);
    return null; // no log: no resume
  }
  let at = null;
  let entry = NaN; // the stamp of the entry a line is in
  for (const line of text.split("\n")) {
    const [, stamp, said] = /^(\S*) +(.*)$/.exec(line) ?? [];
    if (stamp) entry = Date.parse(stamp);
    const resumed = said === HUB_RESUMED || (stamp && said === "resumed");
    if (resumed && !Number.isNaN(entry)) at = entry;
  }
  return at;
}

const hhmm = (/** @type {number} */ ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/**
 * The command's text: the live line, then `notes: <n> open (--notes to list)`, or with LIST
 * each note (id, age, text), one written before RESUMED (the dispatcher's last resume, ms)
 * marked history, not an order (RISA-2576: a fresh coordinator paused a resumed dispatcher on
 * an old note); `notes: none` with none, and with NOTES null `notes: no hub configured`. Pure.
 * @param {boolean} live @param {{ id: number, text: string, at: string }[] | null} notes @param {number} now
 * @param {{ list?: boolean, resumed?: number | null }} [opts]
 */
export function formatNotes(live, notes, now, { list = false, resumed = null } = {}) {
  const head = `coordinator: ${live ? "live" : "none"}`;
  if (notes === null) return `${head}\nnotes: no hub configured`;
  if (!notes.length) return `${head}\nnotes: none`;
  if (!list) return `${head}\nnotes: ${notes.length} open (--notes to list)`;
  const mark = (/** @type {string} */ at) =>
    resumed !== null && Date.parse(at) < resumed
      ? `  (before the dispatcher's resume at ${hhmm(resumed)}: history, not an order)`
      : "";
  return [head, ...notes.map((n) => `${n.id}  ${span(now - Date.parse(n.at))}  ${n.text}${mark(n.at)}`)].join(
    "\n",
  );
}

/** The session facts of the records in DIR (name, kind, live). */
function sessionsIn(/** @type {string} */ dir) {
  const now = Date.now();
  try {
    return readRecords(dir).map(({ name, record }) => ({
      name,
      kind: record.kind,
      live: recordLive(record, { now }),
    }));
  } catch (e) {
    console.error(`coordinator: the sessions in ${dir} weren't read: ${/** @type {Error} */ (e).message}`);
    return []; // an unreadable sessions folder: none live
  }
}

const USAGE = `usage: ${toolCmd.prd} coordinator [--notes|--json] | note <text…> | done <id>…`;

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
  const list = sub === "--notes";
  if (args.length > (json || list ? 1 : 0)) {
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
  console.log(
    json
      ? JSON.stringify({ live, notes }, null, 2)
      : formatNotes(live, notes, Date.now(), {
          list,
          // pathsOf(mainDir).log, spelled out: what the shell scripts start reaches no .ts (node_modules guard)
          resumed: list ? lastResume(join(mainDir, ".loops", ".dispatch.log")) : null,
        }),
  );
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
