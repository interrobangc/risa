// Retiring a project's Claude auto memory for every machine at once: the marker
// (memory-retired.mjs) written in the project's store folder, from a snapshot of what
// this session could read, after a full memory sync. Nothing is deleted: the memory
// files stay on disk and in the store's memory file, and `undo` turns it back.
// `memoryNotice` is the backlog prompt's one line: entries still to move, or entries
// that reached the store (or changed there) after the retirement.
import { createHash } from "node:crypto";
import { inboxStore } from "../loops/config/config.mjs";
import { machineName } from "../loops/fleet/home.mjs";
import { INDEX, copiesIn, memoryDir, readLocal, sync } from "./memory-copy.mjs";
import { MARKER, liveMarker, markerAt, memoryRetired } from "./memory-retired.mjs";
import { prefsHome } from "./prefs-home.mjs";
import { storeFor } from "./inbox-store.mjs";

export { MARKER };

/** The command that retires, and the guide that says how to move the entries first. */
export const RETIRE_COMMAND = "risa backlog memory retire";
export const GUIDE_COMMAND = "risa prompt backlog --guide memory";

/** @typedef {Record<string, string>} Files a memory folder's files: name to text */
/**
 * @typedef {{ status: "retired" | "added" | "already" | "refused" | "undone" | "none",
 *   why?: string, files?: string[], commit?: string | null, lines: string[] }} Result
 */

/** A refusal thrown from inside the store write's edit: nothing is committed. */
class Refusal extends Error {}

const sha = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
/** A name a memory folder may hold, as the memory copy has it. */
const safeName = (/** @type {string} */ name) =>
  /\.md$/.test(name) && !/[/\\\0]/.test(name) && name !== "." && name !== "..";

/** The project's memory file in the store, as the memory copy names it, or null: no store. */
function memoryAt(/** @type {Record<string, any>} */ config) {
  const s = inboxStore(config);
  if (!s) return null;
  return { repo: s.repo, file: `${s.file.replace(/\.md$/, "")}/memory.json` };
}

/** The memory file's files a folder may hold; throws on a file that isn't one. @param {string | null} text @returns {Files} */
function memoryFiles(text) {
  if (text === null || !text.trim()) return {};
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== "object" || (raw.files && typeof raw.files !== "object"))
    throw new Error("the store's memory.json is not a memory file");
  return Object.fromEntries(
    Object.entries(raw.files ?? {}).filter(([name, t]) => safeName(name) && typeof t === "string"),
  );
}

/** FILES' names to the sha256 of each text, keys sorted. @param {Files} files */
const hashes = (files) =>
  Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((name) => [name, sha(/** @type {string} */ (files[name]))]),
  );

/** Whether two hash maps hold the same names and hashes. */
const sameMap = (/** @type {Record<string, string>} */ a, /** @type {Record<string, string>} */ b) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

const refused = (/** @type {string} */ why) => ({
  status: /** @type {const} */ ("refused"),
  why,
  lines: [`memory not retired: ${why}`],
});

/** An error's own text. */
const errorText = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));

/**
 * Retires the project's auto memory, refusing (nothing written) with no store, with the
 * preferences not in the private store, or when the full memory sync it runs first is
 * off, busy or fails; then one store write, on the fresh tip, of the marker from the
 * snapshot taken before that sync (the memory file left as it was), refused while a
 * conflict copy is open there or when the store can't be reached. "added": a retired
 * project whose names or hashes changed; "already": nothing changed, no commit.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {{ env?: Record<string, string | undefined>, configDir?: string, now?: () => Date,
 *   log?: (line: string) => void, sleep?: (ms: number) => void }} [opts]
 * @returns {Result}
 */
export function retire(
  config,
  main,
  { env = process.env, configDir, now = () => new Date(), log, sleep } = {},
) {
  const marker = markerAt(config);
  const memory = memoryAt(config);
  if (!marker || !memory) return refused("no store: auto memory stays as it is");
  let home;
  try {
    home = prefsHome(config, { env });
  } catch (e) {
    return refused(`the store can't be reached: ${errorText(e)}`);
  }
  if (home !== "store") return refused("the preferences aren't in the private store");
  const dir = memoryDir(main, { env, configDir });
  /** @type {Files} */
  let snapshot;
  try {
    snapshot = readLocal(dir);
  } catch (e) {
    return refused(errorText(e));
  }
  let synced;
  try {
    synced = sync(config, main, {
      env,
      configDir,
      now,
      ...(log ? { log } : {}),
      ...(sleep ? { sleep } : {}),
    });
  } catch (e) {
    return refused(`memory sync failed: ${errorText(e)}`);
  }
  if (synced.status !== "synced" && synced.status !== "unchanged")
    return refused(`memory sync ${synced.status}: ${synced.lines.join("; ")}`);
  const files = hashes(snapshot);
  const machine = machineName(env);
  /** @type {ReturnType<typeof liveMarker>} */
  let before = null;
  let commit;
  try {
    commit = storeFor(marker.repo, { env }).writeFiles(
      [marker.file, memory.file],
      (texts) => {
        const copies = copiesIn(memoryFiles(texts[memory.file] ?? null));
        if (copies.length) throw new Refusal(`conflict copies are open: ${copies.join(", ")}`);
        before = liveMarker(texts[marker.file] ?? null);
        if (before && sameMap(before.files ?? {}, files)) return { [marker.file]: null, [memory.file]: null };
        const text = `${JSON.stringify({ at: now().toISOString(), by: machine, files }, null, 2)}\n`;
        return { [marker.file]: text, [memory.file]: null };
      },
      `chore(memory): retire ${config.name}'s auto memory (${machine})`,
      { log: log ?? (() => {}), ...(sleep ? { sleep } : {}) },
    );
  } catch (e) {
    if (e instanceof Refusal) return refused(e.message);
    return refused(`the store can't be reached: ${errorText(e)}`);
  }
  const names = Object.keys(files);
  if (!commit)
    return { status: "already", files: names, commit: null, lines: ["auto memory is already retired"] };
  const status = before ? "added" : "retired";
  return {
    status,
    files: names,
    commit,
    lines: [
      status === "added"
        ? `auto memory retired again: the marker now holds ${names.length} files`
        : `auto memory retired for every machine: ${names.length} files marked`,
    ],
  };
}

/**
 * Undoes a retirement: the marker rewritten as undone in one store commit. "none" with
 * no live marker (or no store). Throws a StoreError when the store can't be reached.
 * @param {Record<string, any>} config a valid config
 * @param {{ env?: Record<string, string | undefined>, now?: () => Date, log?: (line: string) => void }} [opts]
 * @returns {Result}
 */
export function undo(config, { env = process.env, now = () => new Date(), log } = {}) {
  const marker = markerAt(config);
  const none = {
    status: /** @type {const} */ ("none"),
    lines: ["auto memory isn't retired: nothing to undo"],
  };
  if (!marker) return none;
  const machine = machineName(env);
  const commit = storeFor(marker.repo, { env }).write(
    marker.file,
    (text) =>
      liveMarker(text) ? `${JSON.stringify({ undone: now().toISOString(), by: machine }, null, 2)}\n` : null,
    `chore(memory): undo ${config.name}'s auto memory retirement (${machine})`,
    { log: log ?? (() => {}) },
  );
  if (!commit) return none;
  return {
    status: "undone",
    commit,
    lines: ["auto memory retirement undone: sessions launched from now on load it"],
  };
}

/**
 * The backlog prompt's line, or null, from the store's last fetched copies only: not
 * retired, the count of the memory file's entries to move (or its index's text), the
 * command and the guide, the preferences first when they aren't in the private store;
 * retired, each name whose text isn't the marker's. Never throws.
 * @param {Record<string, any>} config a valid config
 * @param {{ env?: Record<string, string | undefined> }} [opts]
 * @returns {string | null}
 */
export function memoryNotice(config, { env = process.env } = {}) {
  try {
    const at = memoryAt(config);
    if (!at) return null;
    const files = memoryFiles(storeFor(at.repo, { env }).read(at.file, { fetch: false }));
    const marker = memoryRetired(config, { env });
    if (marker) {
      const recorded = marker.files ?? {};
      const late = Object.keys(files)
        .sort()
        .filter((name) => recorded[name] !== sha(/** @type {string} */ (files[name])));
      if (!late.length) return null;
      return `auto memory: ${late.join(", ")} arrived or changed after the retirement: move ${late.length === 1 ? "it" : "them"} as the guide says (${GUIDE_COMMAND}), then run ${RETIRE_COMMAND} again`;
    }
    const entries = Object.keys(files).filter((name) => name !== INDEX);
    if (!entries.length && !(files[INDEX] ?? "").trim()) return null;
    const what = entries.length
      ? `${entries.length} ${entries.length === 1 ? "entry" : "entries"}`
      : "the index";
    if (prefsHome(config, { env, fetch: false }) !== "store")
      return `auto memory: ${what} to move once the preferences are in the private store (they come first); then follow the guide (${GUIDE_COMMAND}) and run ${RETIRE_COMMAND}`;
    return `auto memory: ${what} to move: follow the guide (${GUIDE_COMMAND}), then run ${RETIRE_COMMAND}`;
  } catch {
    // fallback: the prompt's line is advisory; any failure prints none
    return null;
  }
}
