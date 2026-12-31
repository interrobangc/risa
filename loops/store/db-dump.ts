// `risa db dump` and the nightly run (fleet-state-2-3): the hub copied with pg_dump into
// ~/.risa/hub-dumps, and once a day on the hub's machine by the state tender.
//
// - dump({ url, dir, run, now, tools }): pg_dump in custom format, by absolute path, the
//   password only in the child's environment (pg-tools.ts pgEnv), into a temporary file
//   renamed to `<db>-<YYYYMMDD>-<HHMMSS>.dump` (local time) once the tool exits 0; then
//   the files of that pattern past the newest KEEP are deleted, nothing else. Folder 0700,
//   file 0600. A failure removes the temporary file and returns the tool's line.
// - isHubHost(url, { interfaces, lookup }): whether the URL's host is this machine (a
//   local address, a name resolving to one, localhost); a pglite: URL is not.
// - nightlyDue({ now, host, files, lastTry, toReport }) (pure): the tender's cheap ask.
//   nightlyState(dir): its inputs from the dumps folder and the state file.
// - nightlyIfDue({ url, env, now, log, start, hubHost }): the tender's ask each round, which starts it.
// - nightly({ env, run, report, now, alive, pid, drill }): the run itself, recording in the
//   state file (state.json beside the dumps) per part (`dump`, `drill`) the last success,
//   the run of failures and the line last reported. After the dump, failed or not, DRILL
//   runs when none was tried this local day (the drill part's `day`), so the hourly tries
//   after a failed dump dump only; the program passes drillChild (`risa db drill` in a
//   child), the function's default is none. A failure is reported, per part, once per run
//   of failures and again when its line changes, and counts as reported only when the
//   report exits 0 (reportIfNew); with today's dump already there it only tries a report
//   still to go. The try ({ at, pid }) is in the state file, so a second run (a restarted
//   tender's) finding a live one exits at once.
// - reportMain({ machine, env }): the checkout a report is filed from: the machine
//   config's repo whose config sets `tool.self`, else the first named, else null.
//
// Every command goes through RUN, so the tests run none.
//
//   node loops/store/db-dump.ts nightly
import { spawn, spawnSync } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { isMain } from "../shared/is-main.mjs";
import { MACHINE_DIR, configFor, hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { findPgTools, pgEnv, socketEnv, urlParts } from "./pg-tools.ts";

/** How many dumps are kept. */
export const KEEP = 7;
/** The dumps folder, under HOME. */
export const DUMPS_DIR = join(MACHINE_DIR, "hub-dumps");
/** The nightly run's record, in the dumps folder. */
export const STATE_FILE = "state.json";
/** The local hour from which the nightly run is due. */
export const NIGHTLY_HOUR = 3;
/** The wait between tries, in ms. */
export const RETRY_MS = 3_600_000;
/** The script `risa report` runs: run under node, never looked up. */
export const REPORT_SCRIPT = fileURLToPath(new URL("../commands/report.ts", import.meta.url));
/** The `risa db` command, whose `drill` the nightly run runs in a child. */
export const DB_CLI_SCRIPT = fileURLToPath(new URL("./db-cli.ts", import.meta.url));
/** This module, for the tender's detached start. */
export const DUMP_SCRIPT = fileURLToPath(import.meta.url);

/** A dump's file name: database, local date, local time. */
const DUMP_NAME = /^(.+)-(\d{8})-(\d{6})\.dump$/;

export type RunResult = { status: number; out: string; err: string };
export type Run = (
  cmd: string,
  args: string[],
  opts?: { env?: Record<string, string | undefined>; cwd?: string },
) => RunResult;
export type Part = {
  lastOk: string | null;
  failures: number;
  failedSince: string | null;
  line: string | null;
  reported: string | null;
  toReport: string | null;
  evidence: string | null;
  day?: string | null;
};
export type NightlyState = { v: 1; try?: { at: string; pid: number }; dump?: Part; drill?: Part };

/** A command in a child: its status, stdout and stderr. */
export const realRun: Run = (cmd, args, { env = process.env, cwd } = {}) => {
  // Past node's 1 MB: a machine's facts, each session's last turns among them, are more on a busy one.
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env,
    cwd,
    timeout: 600_000,
    maxBuffer: 256 * 1024 * 1024,
  });
  return { status: r.status ?? 1, out: r.stdout ?? "", err: `${r.stderr ?? ""}${r.error?.message ?? ""}` };
};

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** NOW's local date as YYYYMMDD. */
const dayOf = (now: number) => {
  const d = new Date(now);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
};
/** NOW's local stamp, YYYYMMDD-HHMMSS. */
export const stampOf = (now: number) => {
  const d = new Date(now);
  return `${dayOf(now)}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

/** The dumps folder for ENV's HOME. */
export const dumpsDir = (env: Record<string, string | undefined>) => join(env.HOME || homedir(), DUMPS_DIR);

/** FILES of the dump pattern, newest first (by their stamp). */
export const dumpsOf = (files: string[]) =>
  files
    .map((f) => ({ f, m: f.match(DUMP_NAME) }))
    .filter((x) => x.m)
    .sort((a, b) => {
      const ka = `${a.m?.[2]}${a.m?.[3]}`;
      const kb = `${b.m?.[2]}${b.m?.[3]}`;
      return ka < kb ? 1 : ka > kb ? -1 : 0;
    })
    .map((x) => x.f);

/** Whether FILES hold a dump of NOW's local day. */
export const dumpToday = (files: string[], now: number) =>
  files.some((f) => f.match(DUMP_NAME)?.[2] === dayOf(now));

/** The folder's names, none when it is missing. */
const listDir = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`db-dump: reading ${dir} failed: ${(e as Error).message}`);
    return [];
  }
};

/** The first non-empty line of a tool's output, or its exit. */
const toolLine = (r: RunResult) =>
  (r.err.trim() || r.out.trim()).split("\n")[0]?.trim() || `exit ${r.status}`;

/**
 * Dumps the database at URL into DIR; deletes the dumps of its own pattern past the newest
 * KEEP. Returns { ok, line, output, file?, pruned? }; LINE is the tool's on a failure.
 * TOOLS: the tools' folder (default findPgTools'); ENV: the base of the child's env.
 */
export function dump({
  url,
  dir,
  run = realRun,
  now = Date.now(),
  tools,
  env = process.env,
}: {
  url: string;
  dir: string;
  run?: Run;
  now?: number;
  tools?: string | null;
  env?: Record<string, string | undefined>;
}) {
  const bin = tools === undefined ? findPgTools({ env }) : tools;
  if (!bin)
    return {
      ok: false,
      line: "no Postgres tools found (pg_dump, pg_restore, psql, createdb, dropdb) on PATH or in the usual folders",
      output: "",
    };
  let parts: ReturnType<typeof urlParts>;
  try {
    parts = urlParts(url);
  } catch {
    return { ok: false, line: "the hub URL doesn't parse as a postgres:// URL", output: "" };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const name = `${(parts.database || "fleet").replace(/[^\w.]/g, "_")}-${stampOf(now)}.dump`;
  const final = join(dir, name);
  // Not of the dump pattern: never pruned as a dump, and removed on a failure.
  const tmp = join(dir, `.${name}.tmp`);
  writeFileSync(tmp, "", { mode: 0o600 });
  // An unlogged table's rows are never kept: a crash of the database drops them too (console_pictures).
  const args = ["--format=custom", "--no-password", "--no-unlogged-table-data", "--file", tmp];
  const r = run(join(bin, "pg_dump"), args, { env: { ...socketEnv(env), ...pgEnv(parts) } });
  if (r.status !== 0) {
    rmSync(tmp, { force: true });
    return { ok: false, line: toolLine(r), output: `${r.err}${r.out}`.trim() };
  }
  chmodSync(tmp, 0o600);
  renameSync(tmp, final);
  const pruned = dumpsOf(listDir(dir)).slice(KEEP);
  for (const f of pruned) rmSync(join(dir, f), { force: true });
  return { ok: true, line: `dumped the hub to ${final}`, output: "", file: final, pruned };
}

// ---- the host -------------------------------------------------------------------

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);
const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]+)$/i;

/**
 * Whether URL's host is this machine: localhost, a loopback or local interface address,
 * or a name LOOKUP resolves to one. A pglite: URL (or one that doesn't parse) is not.
 */
export async function isHubHost(
  url: string,
  {
    interfaces = networkInterfaces(),
    lookup = async (h) => (await dnsLookup(h, { all: true })).map((a: { address: string }) => a.address),
  }: {
    interfaces?: Record<string, { address: string }[] | undefined>;
    lookup?: (host: string) => Promise<string[]>;
  } = {},
) {
  if (!/^postgres(ql)?:/i.test(url)) return false;
  let host;
  try {
    host = urlParts(url).host.toLowerCase();
  } catch {
    // fallback: a URL that doesn't parse names no host of this machine.
    return false;
  }
  if (!host) return false;
  const local = new Set([...LOOPBACK]);
  for (const list of Object.values(interfaces))
    for (const a of list ?? []) local.add(a.address.toLowerCase());
  if (local.has(host)) return true;
  if (IP.test(host)) return false;
  try {
    return (await lookup(host)).some((a) => local.has(a.toLowerCase()));
  } catch (e) {
    // fallback: a name that doesn't resolve here is no host of this machine.
    if ((e as NodeJS.ErrnoException).code !== "ENOTFOUND")
      console.error(`db-dump: looking up ${host} failed: ${(e as Error).message}`);
    return false;
  }
}

// ---- the state file -------------------------------------------------------------

/** The parts the nightly run records. */
export const PARTS = ["dump", "drill"] as const;

/** A part with no history. */
const freshPart = (): Part => ({
  lastOk: null,
  failures: 0,
  failedSince: null,
  line: null,
  reported: null,
  toReport: null,
  evidence: null,
});

/** The state file in DIR; an empty record when it is missing or unreadable. */
export function readState(dir: string) {
  try {
    const j = JSON.parse(readFileSync(join(dir, STATE_FILE), "utf8"));
    return (j && typeof j === "object" ? { ...j, v: 1 } : { v: 1 }) as NightlyState;
  } catch {
    return { v: 1 } as NightlyState;
  }
}

/** Writes STATE to DIR's state file whole (a temp file renamed). */
export function writeState(dir: string, state: NightlyState) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${STATE_FILE}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, join(dir, STATE_FILE));
}

/**
 * The tender's inputs from DIR: the files, the last try's time (ms; null for none) and
 * whether a part still has a report to go.
 */
export function nightlyState(dir: string) {
  const state = readState(dir);
  const at = Date.parse(state.try?.at ?? "");
  return {
    state,
    files: listDir(dir),
    lastTry: Number.isFinite(at) ? at : null,
    toReport: PARTS.some((p) => !!state[p]?.toReport),
  };
}

/**
 * Whether the nightly run is due. Pure. Never off the hub's host or before NIGHTLY_HOUR
 * local; never within RETRY_MS of the last try; else due when there is no dump from today,
 * or a report is still to go.
 */
export function nightlyDue({
  now,
  host,
  files,
  lastTry = null,
  toReport = false,
}: {
  now: number;
  host: boolean;
  files: string[];
  lastTry?: number | null;
  toReport?: boolean;
}) {
  if (!host) return false;
  if (new Date(now).getHours() < NIGHTLY_HOUR) return false;
  if (lastTry !== null && now - lastTry < RETRY_MS) return false;
  return !dumpToday(files, now) || toReport;
}

/**
 * Records a failure's LINE for PART when its run begins or LINE differs from the one last
 * reported (LINE null: nothing new, only a report still to go), then, with one to go,
 * calls REPORT(line, evidence): reported only when it returns 0, else left to go. Mutates
 * and returns STATE.
 */
export function reportIfNew(
  state: NightlyState,
  part: "dump" | "drill",
  line: string | null,
  report: (line: string, evidence: string) => number,
  evidence = "",
) {
  const p = (state[part] ??= freshPart());
  if (line !== null && (p.failures <= 1 || line !== p.reported)) {
    p.toReport = line;
    p.evidence = evidence;
  }
  if (p.toReport) {
    const code = report(p.toReport, p.evidence ?? "");
    if (code === 0) {
      p.reported = p.toReport;
      p.toReport = null;
      p.evidence = null;
    }
  }
  return state;
}

/** Records a success of PART at NOW: its run and anything still to report cleared. */
function succeeded(state: NightlyState, part: "dump" | "drill", now: number) {
  state[part] = { ...freshPart(), lastOk: new Date(now).toISOString() };
}

/** Records a failure of PART with LINE at NOW: one more in its run. */
function failed(state: NightlyState, part: "dump" | "drill", line: string, now: number) {
  const p = (state[part] ??= freshPart());
  p.failures = (p.failures ?? 0) + 1;
  if (p.failures === 1) p.failedSince = new Date(now).toISOString();
  p.line = line;
}

// ---- the report -----------------------------------------------------------------

/**
 * The checkout a nightly failure is reported from: MACHINE's repo whose own config sets
 * `tool.self` (Risa's own), else the first repo named, else null. Reads only.
 */
export function reportMain({
  machine,
  env = process.env,
}: {
  machine: Machine | null;
  env?: Record<string, string | undefined>;
}): string | null {
  const repos = machine?.repos ?? [];
  for (const r of repos) {
    try {
      const path = configFor({ top: r.path, main: r.path });
      if (loadConfig({ path, env, peer: true }).config.tool?.self === true) return r.path;
    } catch (e) {
      console.error(`db-dump: loading the config of ${r.path} failed: ${(e as Error).message}`);
      // A repo whose config doesn't load isn't Risa's own.
    }
  }
  return repos[0]?.path ?? null;
}

/**
 * The default report: this release's report script under node, filed from MAIN
 * (`--main`, never `--risa`); its exit code. No MAIN: 1, nothing run (left to report).
 */
export function reportVia({
  main,
  run = realRun,
  env = process.env,
}: {
  main: string | null;
  run?: Run;
  env?: Record<string, string | undefined>;
}): (line: string, evidence: string) => number {
  return (line, evidence) => {
    if (!main) return 1;
    const child: Record<string, string | undefined> = { ...env, RISA_SESSION_NAME: "hub-nightly" };
    delete child.RISA_CONFIG;
    delete child.RISA_SESSION;
    const args = [REPORT_SCRIPT, line, "--evidence", evidence || "(no output)", "--main", main];
    return run(process.execPath, args, { env: child, cwd: main }).status;
  };
}

// ---- the nightly run ------------------------------------------------------------

/** Whether PID is a live process. */
export const pidAlive = (pid: number) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export type Drill = () => { ok: boolean; line: string; output: string };

/**
 * The drill in a child: `node db-cli.ts drill` under this node, its last line the
 * failure's (the drill's summary). Sync, as the nightly run is.
 */
export const drillChild =
  ({
    env = process.env,
    run = realRun,
  }: { env?: Record<string, string | undefined>; run?: Run } = {}): Drill =>
  () => {
    const r = run(process.execPath, [DB_CLI_SCRIPT, "drill"], { env });
    const output = `${r.out}${r.err}`.trim();
    if (r.status === 0) return { ok: true, line: "", output };
    const last = r.out.trim().split("\n").at(-1)?.trim();
    return { ok: false, line: last || toolLine(r), output };
  };

/**
 * The nightly run; returns its exit code. A live try of another pid in the state file:
 * 0, nothing done. Else the try is written, then: with today's dump there, only a report
 * still to go is tried; else the dump, its failure reported (reportIfNew), then DRILL when
 * none was tried today, its failure reported apart from the dump's.
 */
export function nightly({
  env = process.env,
  run = realRun,
  report,
  now = Date.now(),
  alive = pidAlive,
  pid = process.pid,
  tools,
  out = () => {},
  drill,
}: {
  env?: Record<string, string | undefined>;
  run?: Run;
  report?: (line: string, evidence: string) => number;
  now?: number;
  alive?: (pid: number) => boolean;
  pid?: number;
  tools?: string | null;
  out?: (l: string) => void;
  drill?: Drill;
} = {}) {
  const dir = dumpsDir(env);
  const state = readState(dir);
  const held = Number(state.try?.pid);
  if (held && held !== pid && alive(held)) {
    out(`another nightly run (pid ${held}) is on: leaving it`);
    return 0;
  }
  state.try = { at: new Date(now).toISOString(), pid };
  writeState(dir, state);
  let machine: Machine | null = null;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    out(`db-dump: reading the machine config failed: ${(e as Error).message}`);
    // No config: no hub URL but RISA_HUB_URL's, and no checkout to report from.
  }
  const send = report ?? reportVia({ main: reportMain({ machine, env }), run, env });
  let code = 0;
  if (dumpToday(listDir(dir), now)) {
    for (const p of PARTS) if (state[p]?.toReport) reportIfNew(state, p, null, send);
  } else {
    const url = hubUrlOf(machine, env);
    const r = url
      ? dump({ url, dir, run, now, tools, env })
      : { ok: false, line: "no hub URL on this machine", output: "" };
    if (r.ok) {
      succeeded(state, "dump", now);
      out(r.line);
    } else {
      code = 1;
      failed(state, "dump", r.line, now);
      const line = `the hub's nightly dump failed on ${machineName(env)}: ${r.line}`;
      reportIfNew(state, "dump", line, send, r.output || r.line);
      out(line);
    }
    let drilled = false;
    if (drill && state.drill?.day !== dayOf(now)) {
      drilled = true;
      const d = drill();
      if (d.ok) {
        succeeded(state, "drill", now);
        out("drill passed");
      } else {
        code = 1;
        failed(state, "drill", d.line, now);
        const line = `the hub's nightly drill failed on ${machineName(env)}: ${d.line}`;
        reportIfNew(state, "drill", line, send, d.output || d.line);
        out(line);
      }
      (state.drill as Part).day = dayOf(now);
    }
    for (const p of PARTS)
      if (p !== "dump" && !(p === "drill" && drilled) && state[p]?.toReport)
        reportIfNew(state, p, null, send);
  }
  writeState(dir, state);
  return code;
}

/**
 * Starts `db-dump.ts nightly` detached, for the tender; its pid (0 when none).
 */
export function startNightly(env: Record<string, string | undefined>) {
  const child = spawn(process.execPath, [DUMP_SCRIPT, "nightly"], { detached: true, stdio: "ignore", env });
  child.on("error", () => {});
  child.unref();
  return child.pid ?? 0;
}

/**
 * The tender's ask, each round: on the machine of the hub at URL (HUBHOST), when nightlyDue says so from
 * the dumps folder's state file, start the nightly run (START, its pid) and LOG it. The try's time is
 * written to that file first (the run writes its own pid over it), so the next round or a restarted tender
 * finds it, whatever the run has done by then, and starts no second one.
 */
export async function nightlyIfDue({
  url,
  env,
  now,
  log,
  start = startNightly,
  hubHost = isHubHost,
}: {
  url: string;
  env: Record<string, string | undefined>;
  now: number;
  log: (line: string) => void;
  start?: (env: Record<string, string | undefined>) => number;
  hubHost?: (url: string) => Promise<boolean>;
}) {
  if (!(await hubHost(url))) return;
  const dumps = dumpsDir(env);
  const s = nightlyState(dumps);
  if (!nightlyDue({ now, host: true, files: s.files, lastTry: s.lastTry, toReport: s.toReport })) return;
  writeState(dumps, { ...s.state, try: { at: new Date(now).toISOString(), pid: 0 } });
  log(`started the nightly dump (pid ${start(env)})`);
}

/**
 * The `db status` lines for the hub's machine, from the state file and the folder: the
 * last dump, the last drill (when recorded) and the URL file's delete line.
 */
export function statusLines({ dir, urlFile }: { dir: string; urlFile: string }): string[] {
  const state = readState(dir);
  const said = (p: Part | undefined, fallback: string | null) => {
    const ok = p?.lastOk ?? fallback;
    const last = ok ? ok : "none";
    if (!p?.failures) return last;
    return `${last}; failing since ${p.failedSince} (${p.failures} ${p.failures === 1 ? "try" : "tries"}): ${p.line}${p.toReport ? " (report still to go)" : ""}`;
  };
  const newest = dumpsOf(listDir(dir))[0];
  const lines = [`last dump: ${said(state.dump, newest ? join(dir, newest) : null)}`];
  if (state.drill) lines.push(`last drill: ${said(state.drill, null)}`);
  if (existsSync(urlFile))
    lines.push(`delete ${urlFile} once every machine's config has the hub URL (it holds the password)`);
  return lines;
}

if (isMain(import.meta.url)) {
  const [cmd] = process.argv.slice(2);
  if (cmd !== "nightly") {
    process.stderr.write("usage: node loops/store/db-dump.ts nightly\n");
    process.exit(2);
  }
  try {
    process.exitCode = nightly({ out: (l) => console.log(l), drill: drillChild() });
  } catch (e) {
    process.stderr.write(`db-dump: ${e instanceof Error ? e.message : e}\n`);
    process.exitCode = 1;
  }
}
