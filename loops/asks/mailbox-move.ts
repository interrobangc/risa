// The move of a checkout's mailboxes to the hub (direct-messaging-3, RISA-1525), by hand:
// `risa messages --move [--dry-run]`, which message.ts runs in a process of its own. Nothing
// else starts one, and there is no move back.
//
// moveMail(main) refuses, changing nothing, with every reason it finds: no hub; the hub down or
// older than the mailbox migration; no inbox store; the checkout's pickup watcher, or a live
// session's `messages --wait`, running from another release's loops/ folder; a live session
// started by an older release (its record's `release`), as its hook may still read files. Else it
// writes the marker (messages.ts writeMarker), and the rest is done under the watcher's lock, so
// the note keeps one writer: with the lock free this process takes it, sweeps the open files up
// (message-pickup.ts sweepFiles) and writes the note. A live watcher holding it (by the process
// table: dispatch/watcher.ts watchHolder's rule) is stopped with TERM and the lock taken once it
// has gone; any other holder (a reader's pass) is waited for, its pickup doing both, up to
// WAIT_MS. After the lock is free again a watcher is started (watch-start.ts startWatch, past its
// once-a-minute stamp: offload-last-hop-4), so a move cuts off no session's mail. Run again it
// moves what is left or was written since.
//
//   node mailbox-move.ts --main <main> [--dry-run]
import { readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, configIn, inboxStore, loadConfig, toolCmd } from "../config/config.ts";
import { machineName } from "../fleet/home.ts";
import { compareVersions, versionParts } from "../landing/link-check.ts";
import { HUB_VAR, MachineConfigError } from "../config/machine.ts";
import {
  keepNote,
  liveHolder,
  releaseWatchLock,
  storeName,
  sweepFiles,
  takeWatchLock,
  watchLockOf,
} from "./message-pickup.ts";
import { mailboxDir, movedBox, readNote, undoneFiles, writeMarker } from "./messages.ts";
import { startWatch } from "./watch-start.ts";
import { releaseOf } from "../sessions/release-cycle.ts";
import { liveState, processTable, readRecords, passProbe } from "../sessions/sessions.ts";
import { isMain } from "../shared/is-main.mjs";
import { cacheDir, defaultHub, hubEnv, viaHub } from "../store/live-backend.ts";

/** How long the move waits for a live watcher's pickup. */
export const WAIT_MS = 90_000;
const POLL_MS = 500;

/** This release's loops folder: a message script outside its asks/ is another release's. */
const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");

export type MoveResult =
  { refused: string[]; open: number } | { open: number } | { moved: number; left: string[]; down?: string };
type Table = Map<number, { ppid: number; args: string }>;
type Hub = (op: string, args?: any) => any;

const realOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    // fallback: a release's folder that has gone is still another release's
    return path;
  }
};

/** The script WHAT in ARGS when it runs from another release's loops/ folder, else null. */
function otherRelease(args: string, what: RegExp): string | null {
  const script = what.exec(args)?.[1];
  return script && realOr(dirname(script)) !== realOr(join(LOOPS, "asks")) ? script : null;
}
const PICKER = /(?:^|\s)(\S*\/message(?:-pickup)?\.(?:mjs|ts))(?=\s|$)/;
/** A watcher's command line (dispatch/watcher.ts watchHolder's rule). */
const WATCHER = /message-pickup\.(?:mjs|ts) watch(\s|$)/;
const WAIT = /(?:^|\s)(\S*\/message\.(?:mjs|ts))\s+messages\s(?:.*\s)?--wait(?=\s|$)/;

/**
 * What of MAIN's still reads or writes files as an older release does, a line each with what to
 * restart: the holder of the watcher's lock, the waits under its live sessions, and those sessions
 * started by an older release. A session whose liveness can't be told counts as live, and one
 * whose record names no release as older: neither can be shown to read the hub.
 */
function older(main: string, table: () => Table): string[] {
  const lines: string[] = [];
  const own = releaseOf(join(LOOPS, ".."));
  if (!own) throw new Error(`no version in the package.json of ${join(LOOPS, "..")}`);
  const watcher = liveHolder(watchLockOf(main));
  const records = readRecords(join(main, ".loops", ".sessions"));
  const now = Date.now();
  const probe = passProbe(records, now);
  const live = records.flatMap(({ name, record }: { name: string; record: any }) => {
    const s = liveState(record, { now, probe });
    return s.state === "dead" ? [] : [{ name, record, pid: s.state === "live" ? s.pid : record?.pid }];
  });
  if (!watcher && !live.length) return lines;
  const t = table();
  const picker = watcher && otherRelease(t.get(watcher)?.args ?? "", PICKER);
  if (picker)
    lines.push(
      `the message watcher (pid ${watcher}) runs another release (${picker}): restart this checkout's dispatcher on this one`,
    );
  const byPid = new Map(live.map((s: { pid: number; name: string }) => [s.pid, s.name]));
  for (const [pid, { args }] of t) {
    const script = otherRelease(args, WAIT);
    if (!script) continue;
    const seen = new Set<number>();
    let up: number | undefined = pid;
    while (up && !byPid.has(up) && !seen.has(up)) {
      seen.add(up);
      up = t.get(up)?.ppid;
    }
    if (up && byPid.has(up))
      lines.push(
        `${byPid.get(up)}'s \`messages --wait\` (pid ${pid}) runs another release (${script}): restart it on this one`,
      );
  }
  for (const { name, record } of live) {
    const at = String(record?.release ?? "");
    if (versionParts(at) && compareVersions(at, own) >= 0) continue;
    lines.push(
      `session ${name} was started by ${at ? `release ${at}` : "a release its record doesn't name"}, older than this one (${own}): restart it`,
    );
  }
  return lines;
}

/** MAIN's open message files, as `m5 of backlog`; BAD those that hold no message. */
function openFiles(main: string): { open: string[]; bad: string[] } {
  const to = join(main, ".loops", ".messages-to");
  let names: string[] = [];
  try {
    names = readdirSync(to, { withFileTypes: true })
      .filter((d: any) => d.isDirectory())
      .map((d: any) => d.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const boxes = [{ dir: mailboxDir(main), box: "" }, ...names.map((n) => ({ dir: join(to, n), box: n }))];
  const found = boxes.map(({ dir, box }) => ({ box, ...undoneFiles(dir) }));
  return {
    open: found.flatMap(({ box, open }) => open.map((m) => nameOf(box, m.id))),
    bad: found.flatMap(({ box, bad }) => bad.map((f) => nameOf(box, f, "it holds no message"))),
  };
}

const nameOf = (box: string, id: string, why = "") =>
  `${id} of ${box || "the project's mailbox"}${why ? `: ${why}` : ""}`;

/**
 * Move MAIN's mailboxes to the hub (the header says how). OPEN is how many open messages the
 * files held; LEFT the files still there, named. DRYRUN changes nothing: the count, and what would
 * refuse. HUB, STATEDIR, TABLE, WAITMS, POLLMS, KILL and START are tests'.
 */
export async function moveMail({
  main,
  env = process.env,
  dryRun = false,
  hub,
  stateDir,
  table = processTable,
  waitMs = WAIT_MS,
  pollMs = POLL_MS,
  log = (line: string) => void process.stderr.write(`${line}\n`),
  kill = (pid: number) => process.kill(pid, "SIGTERM"),
  start = (at: string, e: NodeJS.ProcessEnv) => startWatch(at, e, Date.now(), { force: true }),
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  dryRun?: boolean;
  hub?: Hub;
  stateDir?: string;
  table?: () => Table;
  waitMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
  kill?: (pid: number) => void;
  start?: (main: string, env: NodeJS.ProcessEnv) => unknown;
}): Promise<MoveResult> {
  const before = openFiles(main);
  const refused: string[] = [];
  const path = configIn(main);
  const config = path ? loadConfig({ path, env }).config : null;
  if (!config || !inboxStore(config)) refused.push("the project has no inbox store: its mail stays in files");

  let failure: Error | null = null;
  const call = async (op: string, args: any) => {
    try {
      return await (hub ?? defaultHub(env))(op, args);
    } catch (e) {
      failure = e as Error;
      throw e;
    }
  };
  const via = (op: string, args: any) =>
    viaHub(() => call(op, args), { log, dir: stateDir ?? cacheDir(env), kind: "messages" });
  const why = () =>
    failure?.name === "HubOld"
      ? `the hub is older than this release: run ${toolCmd.prd} db migrate`
      : `the hub is down (${failure?.message ?? "it didn't answer a moment ago"})`;

  const machine = machineName(env);
  if (!hub && !hubEnv(env)[HUB_VAR]) refused.push("no hub is configured: the mail stays in files");
  else if (config) {
    const asked = await via("mailbox.summary", { project: storeName(config), machine });
    if (asked.down) refused.push(why());
  }
  refused.push(...older(main, table));
  if (refused.length || !config) return { refused, open: before.open.length };
  if (dryRun) return { open: before.open.length };

  const root = mailboxDir(main);
  const begun = Date.now();
  const noted = readNote(root) !== null;
  if (!movedBox(root))
    writeMarker(root, { project: storeName(config), machine, at: new Date(begun).toISOString() });
  const lock = watchLockOf(main);
  try {
    return await underLock();
  } finally {
    try {
      start(main, env);
    } catch (e) {
      log(
        `messages: no message watcher was started after the move: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** The move once the marker is written: under the lock, or by a holder's pickup. */
  async function underLock(): Promise<MoveResult> {
    /** The watcher this move stopped, once stopped: the lock is waited for, not its pickup. */
    let stopped: number | null = null;
    for (;;) {
      if (takeWatchLock(lock)) {
        try {
          const swept = await sweepFiles({ main, via, out: log });
          const at = movedBox(root);
          if (at && !swept.down) await keepNote(at, via);
          return {
            moved: swept.moved.length,
            left: swept.down
              ? Object.values(openFiles(main)).flat()
              : swept.left.map((f) => nameOf(f.box, f.id, f.why)),
            ...(swept.down ? { down: why() } : {}),
          };
        } finally {
          releaseWatchLock(lock);
        }
      }
      const holder = liveHolder(lock);
      if (stopped === null && holder && WATCHER.test(table().get(holder)?.args ?? "")) {
        try {
          kill(holder);
        } catch {
          // fallback: gone already; the next turn takes the lock
        }
        stopped = holder;
        continue;
      }
      const now = openFiles(main);
      const still = new Set(now.open);
      const moved = before.open.filter((f) => !still.has(f)).length;
      // The watcher's pickup is over once its note is written, after the sweep.
      const note = readNote(root);
      const over = !!note && (Date.parse(note.at) >= begun || (noted && !before.open.length));
      if (stopped === null && over && movedBox(root)?.floors && !now.open.length)
        return { moved, left: now.bad };
      if (Date.now() - begun >= waitMs)
        return {
          moved,
          left: [...now.open, ...now.bad],
          down:
            stopped === null
              ? `the live message watcher hasn't finished within ${Math.round(waitMs / 1000)} s (.loops/.messages-watch.log says why)`
              : `the message watcher (pid ${stopped}) hasn't stopped within ${Math.round(waitMs / 1000)} s`,
        };
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
}

/** The lines for R, moveMail's answer, and the exit code. */
export function moveLines(r: MoveResult): { lines: string[]; code: number } {
  if ("refused" in r) return { lines: r.refused.map((l) => `messages: not moved: ${l}`), code: 1 };
  if ("open" in r) return { lines: [`messages: would move ${r.open} open messages`], code: 0 };
  const lines = [`messages: moved ${r.moved} open messages`];
  if (!r.down && !r.left.length) return { lines, code: 0 };
  const why = r.down ? `${r.down}: ` : "";
  const run = `run ${toolCmd.prd} messages --move again`;
  lines.push(`messages: ${why}${r.left.length} left in files, ${run}`, ...r.left.map((f) => `  ${f}`));
  return { lines, code: 1 };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const [flag, main, ...more] = argv.filter((a: string) => a !== "--dry-run");
  if (flag !== "--main" || !main || more.length) {
    console.error("usage: mailbox-move.ts --main <main> [--dry-run]");
    process.exit(2);
  }
  try {
    const r = await moveMail({ main, dryRun });
    const { lines, code } = moveLines(r);
    if (dryRun && "refused" in r) lines.unshift(`messages: would move ${r.open} open messages`);
    for (const line of lines) console.log(line);
    process.exitCode = code;
  } catch (e) {
    if (!(e instanceof ConfigError || e instanceof MachineConfigError)) throw e;
    console.error(`${toolCmd.prd}: ${e.message.replace(/\n/g, "; ")}`);
    process.exitCode = 1;
  }
}
