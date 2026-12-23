// session-end.ts: what end-session.sh reads before it ends a session, in one Node start
// (RISA-4651): the record, the caller's ancestor claude, whether it ends itself, whether it is
// headless, and the self-end mark were five to eight starts, one after another.
//
//   node session-end.ts named <main> <name> [--twins]
//   node session-end.ts own <main> [<worktree's session>]
//
// Prints shell assignments for the script's eval:
//   end_found     1 when `named`'s record is there; `own`: how the calling session was found,
//                 `record` (the worktree's session is live), `ancestor` (the caller's claude), else empty
//   end_name      the session with a record: NAME, the worktree's, or the caller's own; else empty
//   end_pid       the ancestor claude's pid, for an `ancestor` with no record
//   end_headless  1 when end_name's record is a headless session's
// A session that ends itself is marked here (selfEnded, selfEndItems: end-session.sh's header);
// --twins ends others, so it marks nothing. A mark that fails is one warning, never a failure.
//
// These are only the first reads. What guards a signal or a stop is read again by the script
// right before it: sessions.ts target (the pid is the session's claude), sessions.ts live.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { oursAbove } from "../providers/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { processTable } from "../shared/processes.ts";
import { callerRecord } from "./record-target.ts";
import { defaultDir, isHeadless, readRecord, writeRecord } from "./record.ts";
import { liveRecord } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { topicOfName } from "../roles/door.ts";

type Facts = { found: string; name: string; pid: number | null; headless: boolean };

/** FN's answer with its stderr lines dropped, or null when it throws: a read whose failure reads as none. */
function quiet<T>(fn: () => T): T | null {
  const say = console.error;
  console.error = () => {};
  try {
    return fn();
  } catch {
    // fallback: the script's old read of it sent its failure to /dev/null and went on with none
    return null;
  } finally {
    console.error = say;
  }
}

/**
 * The waiting ids of prd-<topic> NAME's topic now, as a JSON array (RISA-3324), "" for another
 * session, an unreadable backlog or no such row. The backlog command runs on the config lib.sh's
 * backlog_run would give it, in a process of its own: one that fails or exits costs the ids alone.
 */
async function endItems(main: string, name: string): Promise<string> {
  const topic = topicOfName(name, "prd");
  if (!topic) return "";
  try {
    const { backlogConfig } = await import("../commands/backlog-config.ts");
    const env = { ...process.env };
    const config = backlogConfig(env, main);
    if (config) {
      env.RISA_CONFIG = config;
      delete env.RISA_CONFIG_FOUND;
    }
    const backlog = fileURLToPath(new URL("../commands/backlog-front.ts", import.meta.url));
    const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, backlog, "prd", "list", "--json"], {
      cwd: main,
      env,
      encoding: "utf8",
      stdio: ["inherit", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) return "";
    const row = JSON.parse(r.stdout).find((x: { topic?: string }) => x.topic === topic);
    return Array.isArray(row?.waitingIds) ? JSON.stringify(row.waitingIds) : "";
  } catch {
    // fallback: no ids read, so the mark goes without them (the dispatcher takes its own look)
    return "";
  }
}

/** Marks NAME's record as ended by itself (RISA-3188), its topic's waiting ids with it; never fails the end. */
async function markSelf(main: string, dir: string, name: string): Promise<void> {
  const selfEnded = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const items = await endItems(main, name);
  // None read: the field goes, so an earlier end's ids never pass for this one's.
  if (!quiet(() => writeRecord(dir, name, { selfEnded, selfEndItems: items || undefined })))
    console.error(`warning: couldn't mark ${name}'s record as ended by itself`);
}

/** The record of a session named to `end`, marked when it is the caller's own. */
async function named(main: string, name: string, twins: boolean): Promise<Facts> {
  const dir = defaultDir();
  const record = quiet(() => readRecord(dir, name));
  if (!record) return { found: "", name, pid: null, headless: false };
  if (!twins) {
    const own = quiet(() => oursAbove(process.pid, processTable()));
    if (own && own === record.pid) await markSelf(main, dir, name);
  }
  return { found: "1", name, pid: null, headless: isHeadless(record) };
}

/** The calling shell's own session: SESSION's (its worktree's) when live, else its ancestor claude's; marked. */
async function own(main: string, session: string): Promise<Facts> {
  const dir = defaultDir();
  const here = session ? liveRecord(dir, session) : null;
  if (here) {
    await markSelf(main, dir, session);
    return { found: "record", name: session, pid: null, headless: isHeadless(here) };
  }
  let pid: number | null = null;
  try {
    pid = oursAbove(process.pid, processTable());
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
  }
  // The ancestor may be a headless session whose record names its pid, or the daemon's
  // versioned claude, which the walk above never gives (it would be signalled).
  const caller = quiet(() => callerRecord(dir));
  const hit: { name: string; record: SessionRecord } | null = caller && "name" in caller ? caller : null;
  if (hit) await markSelf(main, dir, hit.name);
  return {
    found: pid ? "ancestor" : "",
    name: hit?.name ?? "",
    pid,
    headless: !!hit && isHeadless(hit.record),
  };
}

if (isMain(import.meta.url)) {
  const [cmd, main, name = "", flag, ...more] = process.argv.slice(2);
  const usage = !main || more.length || (flag !== undefined && (cmd !== "named" || flag !== "--twins"));
  if (usage || (cmd !== "own" && !(cmd === "named" && name))) {
    console.error("usage: session-end.ts named <main> <name> [--twins] | own <main> [<session>]");
    process.exit(2);
  }
  const f = cmd === "named" ? await named(main, name, !!flag) : await own(main, name);
  const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  console.log(
    [
      `end_found=${quoted(f.found)}`,
      `end_name=${quoted(f.name)}`,
      `end_pid=${f.pid ?? ""}`,
      `end_headless=${f.headless ? "1" : ""}`,
    ].join("\n"),
  );
}
