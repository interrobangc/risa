// The Claude adapter: Claude Code's background sessions. It owns every spawn of `claude --bg`,
// `claude --bg --resume`, `claude stop`, `claude rm` and `claude agents --json`, the `claude
// attach` line and the one-off `claude -p` line. The facts it relies on: `--bg` prints
// `backgrounded · <id> · <name>` and picks the session's UUID itself; `agents --json` is one array
// of the config folder's live sessions; one daemon per config folder, so every command runs under
// the folder the session was started in (the record's configDir); a resume is `--bg --resume
// <sessionId> "<prompt>"` and nothing else.
//
// RISA_CLAUDE_BIN (claudeBin) is the claude it runs; RISA_HEADLESS_WAIT the seconds a
// launch waits for its session (default 30).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { CLAUDE, shWord } from "../../config/host.ts";
import {
  processOf,
  processProbe,
  processesOf,
  runs,
  sleep,
  startOf,
  waitDeadline,
  workingIn,
} from "../../shared/processes.ts";
import { Refusal } from "../adapter.ts";
import { claudeBin, claudeEnv, claudeEnvPrefix, claudeName, defaultHome } from "../claude/home.ts";
import { account } from "../claude/login.ts";
import { wrote } from "../claude/wrote.ts";
import type { Adapter, LaunchFound, Launched, LeftLaunch, RunnerRecord, RunnerState } from "../adapter.ts";

/** A row of `agents --json`. */
export type AgentRow = {
  pid?: number;
  id?: string;
  sessionId?: string;
  name?: string;
  kind?: string;
  startedAt?: number;
  status?: string | null;
  waitingFor?: unknown;
  state?: string;
  cwd?: string;
};

/** Which row a caller wants: by `--bg`'s printed id, else the session's id, else its name. */
export type Want = { bgId?: string | null; sessionId?: string; name?: string };

/** What the caller still builds for a Claude launch (`Launch.built`): its settings file and its arguments. */
export type ClaudeBuilt = { settingsFile: string; args: string[] };

/** The choice for a recorded config folder: the default unsets the variable. */
const choiceOf = (dir: string | undefined) =>
  !dir || dir === defaultHome() ? { dir: null, from: "record" } : { dir, from: "record" };

/** The env a claude runs under for a record's config folder. */
const envFor = (configDir: string | undefined): NodeJS.ProcessEnv =>
  claudeEnv(process.env, choiceOf(configDir));

/** The config folder a claude with ENV uses. */
const configDirOf = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CLAUDE_CONFIG_DIR || defaultHome(env);

/** The background row of `agents --json` for BGID, else SESSIONID, else NAME; null. Pure. */
export function rowFor(rows: unknown, { bgId, sessionId, name }: Want): AgentRow | null {
  if (!Array.isArray(rows)) return null;
  const bg = (rows as AgentRow[]).filter((r) => r && typeof r === "object" && r.kind === "background");
  if (bgId) {
    const byBg = bg.find((r) => typeof r.id === "string" && r.id.startsWith(bgId));
    if (byBg) return byBg;
  }
  if (sessionId) {
    const byId = bg.find((r) => r.sessionId === sessionId);
    if (byId) return byId;
  }
  if (name) return bg.find((r) => r.name === name) ?? null;
  return null;
}

/** The background id in `claude --bg`'s output (`backgrounded · <id> · <name>`), or null. Pure. */
export function parseBg(text: string): string | null {
  const m = /^\s*backgrounded\s+·\s+([0-9a-f]{4,})(?:\s+·|\s*$)/m.exec(text ?? "");
  return m ? (m[1] as string) : null;
}

/** The record's fields from a row, its pid's start (epoch ms) and the config folder. Pure. */
export function recordFields(row: AgentRow, startedMs: number, configDir: string): Launched {
  return {
    pid: row.pid as number,
    started: new Date(startedMs).toISOString(),
    sessionId: row.sessionId,
    bgId: row.id,
    configDir,
  };
}

/** claude ARGS under ENV, at most TIMEOUT ms when given: { code, out } (stdout and stderr together). */
function claude(args: string[], env: NodeJS.ProcessEnv, timeout?: number): { code: number; out: string } {
  const r = spawnSync(claudeBin(env), args, {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
  });
  if (r.error) return { code: 127, out: r.error.message };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The first line of OUT that says something. */
const firstLine = (out: string): string =>
  out
    .split("\n")
    .map((l: string) => l.trim())
    .find((l: string) => l && !/^Starting background service/.test(l)) ?? "";

/** `agents --json`'s rows, or [] when it fails or doesn't parse (a launch's poll). */
function agents(env: NodeJS.ProcessEnv): AgentRow[] {
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    return r.status === 0 ? JSON.parse(r.stdout) : [];
  } catch (e) {
    console.error(`headless: can't parse the agents --json rows: ${(e as Error)?.message ?? e}`);
    return [];
  }
}

/** `agents --json`'s rows under ENV; throws when the call fails or its output doesn't parse. */
function agentsStrict(env: NodeJS.ProcessEnv): unknown {
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
  });
  if (r.error) throw r.error;
  if (r.status !== 0)
    throw new Error(
      `${r.stderr ?? ""}`
        .split("\n")
        .find((l: string) => l.trim())
        ?.trim() || `exit ${r.status}`,
    );
  return JSON.parse(r.stdout);
}

/** How long one `agents --json` read serves later records of the same config folder, whatever pass they are of. */
const ROWS_TTL_MS = 2000;
/** How long it serves the records of its own pass (one readRecords), which may be slow over many. */
const PASS_TTL_MS = 60_000;
/** Each config folder's last read. */
const rowsRead = new Map<string, { at: number; rows?: unknown; error?: unknown }>();

/**
 * ROWS with no pid on those whose process is gone now, by one ps: such a row can't make a later
 * record of the pass ask again, while a pid that goes after the read still does. As given when ps fails.
 */
function runningRows(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  const procs = processesOf(rows.map((r: AgentRow | null | undefined) => r?.pid as number));
  if (!procs) return rows;
  return rows.map((r: AgentRow | null | undefined) =>
    r?.pid && !procs.has(r.pid) ? { ...r, pid: undefined } : r,
  );
}

/**
 * agentsStrict's runningRows, the result (rows or failure) kept per config folder: ROWS_TTL_MS, or
 * PASS_TTL_MS for a record of the pass it was made in (PASS, its start). A read made before SINCE
 * is not used.
 */
function agentsCached(env: NodeJS.ProcessEnv, since?: number, pass?: number): unknown {
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  let hit = rowsRead.get(key);
  const ttl = hit && pass !== undefined && hit.at >= pass ? PASS_TTL_MS : ROWS_TTL_MS;
  if (!hit || Date.now() - hit.at > ttl || (since !== undefined && hit.at < since)) {
    hit = { at: Date.now() };
    try {
      hit.rows = runningRows(agentsStrict(env));
    } catch (e) {
      hit.error = e;
    }
    rowsRead.set(key, hit);
  }
  if (hit.error) throw hit.error;
  return hit.rows;
}

/** Polls `agents --json` every second for the row, up to RISA_HEADLESS_WAIT seconds. */
function waitRow(want: Want, env: NodeJS.ProcessEnv): AgentRow | null {
  const deadline = waitDeadline();
  for (;;) {
    const row = rowFor(agents(env), want);
    if (row && Number.isInteger(row.pid) && (row.pid as number) > 0) return row;
    if (Date.now() >= deadline) return null;
    sleep(1000);
  }
}

/**
 * Runs the `--bg` ARGS under ENV, waits for the row WANT names and returns its
 * fields with the pid's start; on failure stops what it saw start and throws.
 */
function start(name: string, args: string[], want: Want, env: NodeJS.ProcessEnv): Launched {
  const bg = claude(args, env);
  const bgId = parseBg(bg.out);
  const stopIt = (id: string | null | undefined) => {
    if (id) claude(["stop", id], env);
  };
  if (bg.code !== 0) {
    stopIt(bgId);
    throw new Refusal(
      `${name} didn't start headless: ${firstLine(bg.out) || `claude --bg exited ${bg.code}`}`,
    );
  }
  // By the id --bg printed: it picks the session's UUID itself (RISA-3012).
  const row = waitRow({ ...want, bgId }, env);
  if (!row) {
    stopIt(bgId ?? want.sessionId?.slice(0, 8));
    throw new Refusal(`${name} didn't start headless: no agents --json row for it; stopped`);
  }
  const startedMs = startOf(row.pid as number);
  if (startedMs === null) {
    stopIt(row.id ?? bgId);
    throw new Refusal(`${name} didn't start headless: its pid ${row.pid} is gone; stopped`);
  }
  return recordFields({ ...row, id: row.id ?? bgId ?? undefined }, startedMs, configDirOf(env));
}

/** The daemon's row of RECORD's bgId (else its sessionId), from the kept read of its config folder. */
function rowState(record: RunnerRecord, since?: number, pass?: number): RunnerState {
  if (!record?.bgId) return { state: "gone" };
  let list;
  try {
    list = agentsCached(envFor(record.configDir), since, pass);
  } catch (e) {
    return { state: "unknown", cause: `claude agents failed: ${(e as Error)?.message ?? e}` };
  }
  const row = rowFor(list, { bgId: record.bgId, sessionId: record.sessionId });
  return row && Number.isInteger(row.pid) && (row.pid as number) > 0
    ? { state: "live", pid: row.pid as number, status: row.status, waitingFor: row.waitingFor }
    : { state: "gone" };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The background session working in the launch's folder. The daemon that runs it says which session
 * it is, and its account is whichever of HOMES has its row; the launch's id is in its settings file.
 */
function find({ cwd, settingsFile, homes, table }: LeftLaunch): LaunchFound {
  const mine = [...table]
    .filter(([, p]) => adapter.ours(p.args, { background: true }) && !adapter.service(p.args))
    .map(([pid]) => pid);
  const { live, unread } = workingIn(cwd, mine);
  if (!live.length)
    return unread.length
      ? { state: "unknown", cause: `the folder of claude pid ${unread.join(", ")} couldn't be read` }
      : { state: "none" };
  const failed: string[] = [];
  for (const home of homes) {
    let rows: AgentRow[];
    try {
      const read = agentsCached(envFor(home), Date.now());
      rows = Array.isArray(read) ? (read as AgentRow[]) : [];
    } catch (e) {
      // Another account may have the row; said in the cause when none does.
      failed.push(message(e));
      continue;
    }
    const row = rows.find((r) => r.kind === "background" && live.includes(r.pid as number));
    const proc = row && processOf(row.pid as number);
    if (!row || !proc) continue;
    const settings = existsSync(settingsFile)
      ? (JSON.parse(readFileSync(settingsFile, "utf8")) as { env?: Record<string, string> })
      : null;
    return {
      state: "live",
      pid: row.pid as number,
      fields: {
        ...recordFields(row, proc.startedMs, home),
        launchId: settings?.env?.RISA_SESSION_ID,
        settingsFile,
        cli: undefined,
      },
    };
  }
  const why = failed.length ? ` (${failed.join("; ")})` : "";
  return {
    state: "unknown",
    cause: `claude pid ${live.join(", ")} works in ${cwd}, with no background row${why}`,
  };
}

/** Claude Code's background sessions. */
export const adapter: Adapter = {
  id: CLAUDE,
  wrote,
  account,
  can: {
    remoteControl: true,
    // A post reaches a running session through a socket of its own, not through here.
    liveInput: false,
    attach: true,
    skills: true,
    sandbox: false,
    ownUsage: true,
    hosted: true,
    companion: false,
  },
  /** `claude --bg --name <d> --session-id <launchId> --settings <file> <args…>`, then its row. */
  launch({ name, display, launchId, env, built }) {
    const { settingsFile, args: rest } = built as ClaudeBuilt;
    const named = rest.some((a) => a === "--name" || a === "-n" || a.startsWith("--name="));
    // --session-id: ignored by --bg since 2.1.340 (RISA-3012) and read by nothing here.
    const args = [
      "--bg",
      ...(named ? [] : ["--name", display]),
      "--session-id",
      launchId,
      "--settings",
      settingsFile,
      ...rest,
    ];
    return start(name, args, { name: named ? undefined : display }, env);
  },
  /** `claude --bg --resume <sessionId> "<prompt>"` only, under the record's config folder. */
  resume(record, prompt) {
    const name = record.name ?? String(record.sessionId);
    if (!record.sessionId) throw new Refusal(`${name} has no session to resume`);
    return start(
      name,
      ["--bg", "--resume", record.sessionId, prompt],
      { sessionId: record.sessionId },
      envFor(record.configDir),
    );
  },
  send(record) {
    throw new Refusal(`${record.name ?? record.sessionId}: a Claude session takes no input here`);
  },
  /** `claude stop <bgId>` under the record's config folder. */
  stop(record) {
    const r = claude(["stop", String(record.bgId)], envFor(record.configDir));
    return r.code === 0
      ? { ok: true, said: "" }
      : { ok: false, said: firstLine(r.out) || `claude stop exited ${r.code}` };
  },
  /**
   * By the daemon's rows: it restarts its sessions under new pids, so a session whose recorded pid is
   * gone is live under its row's while that one runs (RISA-3321, RISA-3329). A session is gone only on
   * a second, fresh read. The rows are kept a moment, and one it moved twice within that has a kept row naming
   * a pid already gone (RISA-3341): such a row asks for a read made from now on, no row for one made
   * since the record's PASS began, so a pass over many gone records makes one call (RISA-3500).
   * HELD, the record's pid runs: a session the daemon dropped can leave it running under a child
   * that outlived it, so no row, twice, is gone all the same (RISA-3458). A failed read is unknown.
   */
  state(
    record,
    {
      pass,
      held,
      probe = processProbe,
      read = (r: RunnerRecord, opts?: { since?: number }) => rowState(r, opts?.since, pass),
    } = {},
  ) {
    if (held) {
      const kept = { state: "live" as const, pid: record.pid as number };
      if (!record.bgId) return kept;
      const first = read(record);
      if (first.state !== "gone") return first.state === "live" ? kept : first;
      const again = read(record, { since: pass ?? Date.now() });
      return again.state === "live" ? kept : again;
    }
    // A read this call makes itself is fresh, so the second one reads again only past a kept read.
    const start = Date.now();
    let row = read(record);
    for (let again = true; ; again = false) {
      if (row.state === "unknown") return row;
      if (row.state === "live") {
        const now = probe(row.pid);
        if (now.state === "unknown") return now;
        if (now.state === "running") return { ...row, startedMs: now.proc.startedMs };
      }
      if (!again) return { state: "gone" };
      row = read(record, { since: row.state === "live" ? start : Math.min(start, pass ?? start) });
    }
  },
  /**
   * One that runs the claude command, or, with BACKGROUND, Claude Code's versioned binary
   * (`…/claude/versions/<v> --resume …`: a background session's, whose argv[0] names no `claude`,
   * RISA-4366). A signal to that one took the background daemon down (RISA-4249).
   */
  ours(args, { env, background = false } = {}) {
    if (runs(args, claudeName(env))) return true;
    const first = (args ?? "").trim().split(/\s+/)[0] ?? "";
    return background && /(?:^|\/)claude\/versions\/[^/]+$/.test(first);
  },
  /** The daemon (`claude daemon run`) or a session's terminal host (`claude bg-pty-host`). */
  service(args) {
    const words = (args ?? "").trim().split(/\s+/);
    return words[1] === "daemon" || words.some((w) => w === "bg-pty-host" || w === "--bg-pty-host");
  },
  find,
  /** By CLAUDE_JOB_DIR, whose name is the job's id, and CLAUDE_PID. */
  ownJob(env) {
    const id = basename((env.CLAUDE_JOB_DIR ?? "").replace(/\/+$/, ""));
    return id ? { id, pid: env.CLAUDE_PID ? Number(env.CLAUDE_PID) : null } : null;
  },
  /** `claude stop <id>`. */
  stopJob(id, env) {
    const r = claude(["stop", id], env);
    return r.code === 0
      ? { ok: true, said: "" }
      : { ok: false, said: `claude stop ${id} failed: ${firstLine(r.out) || `exit ${r.code}`}` };
  },
  /** `CLAUDE_CONFIG_DIR=<dir> claude attach <bgId>` (`env -u CLAUDE_CONFIG_DIR …` for the default). */
  attachLine(record) {
    if (!record.bgId) return null;
    return `${claudeEnvPrefix(choiceOf(record.configDir))}${shWord(claudeBin())} attach ${shWord(record.bgId)}`;
  },
  /**
   * `claude rm <bgId>` under the record's config folder: an ended background session leaves the
   * list, its conversation kept. Never with a flag that forces or discards: what claude finds
   * unsafe to remove stays (RISA-3266).
   */
  remove(record) {
    const r = claude(["rm", String(record.bgId)], envFor(record.configDir), 15_000);
    return r.code === 0
      ? { ok: true, said: "" }
      : { ok: false, said: firstLine(r.out) || `claude rm exited ${r.code}` };
  },
  /** `claude -p`, whose answer is its stdout. The sandbox and the folders don't bind it. */
  oneShot({ prompt, model, agents, agent, permissionMode, env = process.env }) {
    return [
      claudeBin(env),
      "-p",
      ...(model ? ["--model", model] : []),
      ...(agent ? ["--agents", JSON.stringify(agents), "--agent", agent] : []),
      "--permission-mode",
      permissionMode,
      prompt,
    ];
  },
};
