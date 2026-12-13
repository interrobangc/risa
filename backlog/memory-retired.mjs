// Whether a project retired its Claude auto memory: the marker `memory-retired.json` in
// the project's store folder (`<folder>/`, the inbox file's stem, as the memory copy
// names its memory file), `{ at, by, files }` live, `{ undone, by }` once undone.
// The one reader, `memoryRetired`, reads the store's last fetched copy and never throws.
//
// The launchers ask it as a child process (the store module's top-level await keeps the
// host module's synchronous loader from importing it): `node backlog/memory-retired.mjs
// <main>` exits 0 when <main>'s project is retired and 2 when not, printing nothing
// itself (a config load may still warn), and 3 on a failure it caught, its message on
// stderr. 1 is never an answer: Node exits 1 on an uncaught error (a transitive import
// failing before the catch), so the launcher reads 1, 3 and worse as a broken reader
// (RISA-3626).
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { configIn, inboxStore, loadConfig } from "../loops/config/config.mjs";
import { storeFor } from "./inbox-store.mjs";

/** The marker's name in the project's store folder. */
export const MARKER = "memory-retired.json";

/** @typedef {{ at: string, by?: string, files?: Record<string, string> }} Marker a live marker */

/**
 * The store's repo and the marker's file there, or null: no store.
 * @param {Record<string, any>} config a valid config
 * @returns {{ repo: string, file: string } | null}
 */
export function markerAt(config) {
  const s = inboxStore(config);
  if (!s) return null;
  return { repo: s.repo, file: `${s.file.replace(/\.md$/, "")}/${MARKER}` };
}

/**
 * A marker's text parsed: the object when it has an `at`, else null (undone, broken,
 * none).
 * @param {string | null} text
 * @returns {Marker | null}
 */
export function liveMarker(text) {
  if (text === null || !text.trim()) return null;
  try {
    const raw = JSON.parse(text);
    return raw && typeof raw === "object" && typeof raw.at === "string" ? raw : null;
  } catch {
    // fallback: a broken marker reads as not retired
    return null;
  }
}

/**
 * The project's live marker, or null: no store, no clone, a broken file, an undone
 * marker, any error. Reads the last fetched copy unless FETCH.
 * @param {Record<string, any>} config a valid config
 * @param {{ env?: Record<string, string | undefined>, fetch?: boolean }} [opts]
 * @returns {Marker | null}
 */
export function memoryRetired(config, { env = process.env, fetch = false } = {}) {
  try {
    const at = markerAt(config);
    if (!at) return null;
    return liveMarker(storeFor(at.repo, { env }).read(at.file, { fetch }));
  } catch (e) {
    // fallback: any failure reads as not retired: a launch never fails on it, said in one line
    console.error(`memory: ${e instanceof Error ? e.message : e}; the retirement marker was not read`);
    return null;
  }
}

/** Whether MAIN's project is retired: its config as every command finds it. @param {string | undefined} main */
function retiredAt(main) {
  if (!main) return false;
  try {
    const path = configIn(main);
    if (!path) return false;
    const { config } = loadConfig({ path, env: process.env });
    return memoryRetired(config) !== null;
  } catch {
    // fallback: no config or one that won't load: not retired
    return false;
  }
}

const self = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path to compare: not run as a command
    return false;
  }
})();
/** The reader's exit code for "not retired": one Node never uses for an uncaught error. */
export const NOT_RETIRED = 2;
/** The reader's exit code for a failure it caught itself. */
export const READER_CRASH = 3;
if (self) {
  let code;
  try {
    code = retiredAt(process.argv[2]) ? 0 : NOT_RETIRED;
  } catch (e) {
    console.error(`memory-retired: ${e instanceof Error ? e.message : e}`);
    code = READER_CRASH;
  }
  process.exit(code);
}
