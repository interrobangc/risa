// Retiring a project's Claude auto memory for every machine at once: the marker
// (memory-retired.ts) written in the project's store folder, from a snapshot of what
// this session could read, after a full memory sync. Nothing is deleted: the memory
// files stay on disk and in the store's memory file, and `undo` turns it back.
// `memoryNotice` is the backlog prompt's one line: entries still to move, or entries
// that reached the store (or changed there) after the retirement.
import { createHash } from "node:crypto";
import { machineName } from "../config/machine-name.ts";
import { INDEX, copiesIn, memoryDir, parseStore, readLocal, safeOnly, storeOf, sync } from "./memory-copy.ts";
import type { Files, Result as SyncResult } from "./memory-copy.ts";
import { MARKER, liveMarker, markerAt, memoryRetired } from "./memory-retired.ts";
import { storeFor } from "../store/private-store-write.ts";

export { MARKER };

/** The command that retires, and the guide that says how to move the entries first. */
export const RETIRE_COMMAND = "risa backlog memory retire";
export const GUIDE_COMMAND = "risa doc desk";
/** The guide's section in what that prints. */
export const GUIDE_SECTION = "Move the auto memory";

type Env = Record<string, string | undefined>;
type Config = Record<string, any>;
type Result = {
  status: "retired" | "added" | "already" | "refused" | "undone" | "none";
  why?: string;
  files?: string[];
  commit?: string | null;
  lines: string[];
};

/** A refusal thrown from inside the store write's edit: nothing is committed. */
class Refusal extends Error {}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
/** Only FILES' entries whose text is a string: a hand-edited memory.json may hold others (RISA-3612). */
const textsOnly = (files: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(files).filter(([, text]) => typeof text === "string")) as Files;
/** The memory file's files a folder may hold, as the memory copy reads them, string texts only; throws on a file that isn't one. */
const memoryFiles = (text: string | null): Files => textsOnly(safeOnly(parseStore(text)));

/** FILES' names to the sha256 of each text, keys sorted. */
const hashes = (files: Files) =>
  Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((name) => [name, sha(files[name] as string)]),
  );

/** Whether two hash maps hold the same names and hashes. */
const sameMap = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

const refused = (why: string) => ({
  status: "refused" as const,
  why,
  lines: [`memory not retired: ${why}`],
});

/** Where the preferences live, asked of the caller: they take what the memory held, so they go first. */
type PrefsHome = (opts: { env?: Env; fetch?: boolean }) => "store" | "repo";

/** An error's own text. */
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Retires the project's auto memory, refusing (nothing written) with no store, with the
 * preferences not in the private store, or when the full memory sync it runs first is
 * off, busy or fails; then one store write, on the fresh tip, of the marker from the
 * snapshot taken before that sync (the memory file left as it was), refused while a
 * conflict copy is open there or when the store can't be reached. "added": a retired
 * project whose names or hashes changed; "already": nothing changed, no commit.
 * CONFIG: a valid config; MAIN: the project's main checkout.
 */
export function retire(
  config: Config,
  main: string,
  {
    env = process.env,
    configDir,
    prefsHome,
    now = () => new Date(),
    log,
    sleep,
  }: {
    env?: Env;
    configDir?: string;
    prefsHome: PrefsHome;
    now?: () => Date;
    log?: (line: string) => void;
    sleep?: (ms: number) => void;
  },
): Result {
  const marker = markerAt(config);
  const memory = storeOf(config);
  if (!marker || !memory) return refused("no store: auto memory stays as it is");
  let home: ReturnType<PrefsHome>;
  try {
    home = prefsHome({ env });
  } catch (e) {
    return refused(`the store can't be reached: ${errorText(e)}`);
  }
  if (home !== "store") return refused("the preferences aren't in the private store");
  const dir = memoryDir(main, { env, configDir });
  let snapshot: Files;
  try {
    snapshot = readLocal(dir);
  } catch (e) {
    return refused(errorText(e));
  }
  let synced: SyncResult;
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
  let before: ReturnType<typeof liveMarker> = null;
  let commit: string | null;
  try {
    commit = storeFor(marker.repo, { env }).writeFiles(
      [marker.file, memory.file],
      (texts) => {
        let tip: Files;
        try {
          tip = memoryFiles(texts[memory.file] ?? null);
        } catch (e) {
          throw new Refusal(`the store's memory.json is not a memory file (${errorText(e)})`);
        }
        const copies = copiesIn(tip);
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
    return refused(`the store write failed: ${errorText(e)}`);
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
 * CONFIG: a valid config.
 */
export function undo(
  config: Config,
  {
    env = process.env,
    now = () => new Date(),
    log,
  }: { env?: Env; now?: () => Date; log?: (line: string) => void } = {},
): Result {
  const marker = markerAt(config);
  const none = {
    status: "none" as const,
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

/** The line of entries still to move, WHAT they are; PREFSFIRST: the preferences aren't in the private store yet. */
export const moveLine = (what: string, prefsFirst: boolean) =>
  prefsFirst
    ? `auto memory: ${what} to move once the preferences are in the private store (they come first); then follow the guide (_${GUIDE_SECTION}_ in what ${GUIDE_COMMAND} prints) and run ${RETIRE_COMMAND}`
    : `auto memory: ${what} to move: follow the guide (_${GUIDE_SECTION}_ in what ${GUIDE_COMMAND} prints), then run ${RETIRE_COMMAND}`;

/**
 * The backlog prompt's line, or null, from the store's last fetched copies only: not
 * retired, the count of the memory file's entries to move (or its index's text), the
 * command and the guide, the preferences first when they aren't in the private store;
 * retired, each name whose text isn't the marker's. Never throws.
 * CONFIG: a valid config.
 */
export function memoryNotice(
  config: Config,
  { env = process.env, prefsHome }: { env?: Env; prefsHome: PrefsHome },
): string | null {
  try {
    const at = storeOf(config);
    if (!at) return null;
    const files = memoryFiles(storeFor(at.repo, { env }).read(at.file, { fetch: false }));
    const marker = memoryRetired(config, { env });
    if (marker) {
      const recorded = marker.files ?? {};
      const late = Object.keys(files)
        .sort()
        .filter((name) => recorded[name] !== sha(files[name] as string));
      if (!late.length) return null;
      return `auto memory: ${late.join(", ")} arrived or changed after the retirement: move ${late.length === 1 ? "it" : "them"} as the guide says (_${GUIDE_SECTION}_ in what ${GUIDE_COMMAND} prints), then run ${RETIRE_COMMAND} again`;
    }
    const entries = Object.keys(files).filter((name) => name !== INDEX);
    if (!entries.length && !(files[INDEX] ?? "").trim()) return null;
    const what = entries.length
      ? `${entries.length} ${entries.length === 1 ? "entry" : "entries"}`
      : "the index";
    return moveLine(what, prefsHome({ env, fetch: false }) !== "store");
  } catch (e) {
    // fallback: the prompt's line is advisory; any failure prints none, said in one line
    console.error(
      `memory: ${e instanceof Error ? e.message : e}; the backlog prompt's memory line was skipped`,
    );
    return null;
  }
}
