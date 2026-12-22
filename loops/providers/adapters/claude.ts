// The Claude adapter: Claude Code's background sessions. It owns every spawn of `claude --bg`,
// `claude --bg --resume`, `claude stop`, `claude rm` and `claude agents --json`, the `claude
// attach` line and the one-off `claude -p` line. The facts it relies on: `--bg` prints
// `backgrounded · <id> · <name>` and picks the session's UUID itself; `agents --json` is one array
// of the config folder's live sessions; one daemon per config folder, so every command runs under
// the folder the session was started in (the record's configDir); a resume is `--bg --resume
// <sessionId> "<prompt>"` and nothing else.
//
// RISA_CLAUDE_BIN (host.ts claudeBin) is the claude it runs; RISA_HEADLESS_WAIT the seconds a
// launch waits for its session (default 30).
import { spawnSync } from "node:child_process";
import { CLAUDE, claudeBin, claudeEnv, claudeEnvPrefix, defaultHome, shWord } from "../../config/host.ts";
import { sleep, startOf, waitDeadline } from "../../shared/processes.ts";
import { Refusal } from "../adapter.ts";
import type { Adapter, AgentRow, Launched, RunnerRecord, Stopped } from "../adapter.ts";

/** Which row a caller wants: by `--bg`'s printed id, else the session's id, else its name. */
export type Want = { bgId?: string | null; sessionId?: string; name?: string };

/** What the caller still builds for a Claude launch (`Launch.built`): its settings file and its arguments. */
export type ClaudeBuilt = { settingsFile: string; args: string[] };

/** The host layer's choice for a recorded config folder: the default unsets the variable. */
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
/** The filter of a read that names none: the rows as read. */
const asRead = (rows: unknown): unknown => rows;
/** Each config folder's reads, one a filter (RISA-4090): a read through one filter never serves another's. */
const rowsRead = new Map<
  string,
  Map<(rows: unknown) => unknown, { at: number; rows?: unknown; error?: unknown }>
>();

/**
 * agentsStrict through FILTER, its result (rows or failure) kept per config folder and filter:
 * ROWS_TTL_MS, or PASS_TTL_MS for a record of the pass it was made in (PASS, its start). A read
 * made before SINCE is not used.
 */
function agentsCached(
  env: NodeJS.ProcessEnv,
  since?: number,
  pass?: number,
  filter: (rows: unknown) => unknown = asRead,
): unknown {
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  let byFilter = rowsRead.get(key);
  if (!byFilter) rowsRead.set(key, (byFilter = new Map()));
  let hit = byFilter.get(filter);
  const ttl = hit && pass !== undefined && hit.at >= pass ? PASS_TTL_MS : ROWS_TTL_MS;
  if (!hit || Date.now() - hit.at > ttl || (since !== undefined && hit.at < since)) {
    hit = { at: Date.now() };
    try {
      hit.rows = filter(agentsStrict(env));
    } catch (e) {
      hit.error = e;
    }
    byFilter.set(filter, hit);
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

/** Claude Code's background sessions. */
export const adapter: Adapter = {
  id: CLAUDE,
  can: {
    remoteControl: true,
    // A post reaches a running session through a socket of its own, not through here.
    liveInput: false,
    attach: true,
    skills: true,
    sandbox: false,
    ownUsage: true,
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
  resume(record, prompt, name = String(record.sessionId)) {
    if (!record.sessionId) throw new Refusal(`${name} has no session to resume`);
    return start(
      name,
      ["--bg", "--resume", record.sessionId, prompt],
      { sessionId: record.sessionId },
      envFor(record.configDir),
    );
  },
  send(record, _text, name = String(record.sessionId)) {
    throw new Refusal(`${name}: a Claude session takes no input here`);
  },
  /** `claude stop <bgId>` under the record's config folder. */
  stop(record) {
    const r = claude(["stop", String(record.bgId)], envFor(record.configDir));
    return r.code === 0
      ? { ok: true, said: "" }
      : { ok: false, said: firstLine(r.out) || `claude stop exited ${r.code}` };
  },
  /** The daemon's row of the record's bgId (else sessionId), from the cached read of its config folder. */
  state(record, { since, pass, filter, rows } = {}) {
    if (!record?.bgId) return { state: "gone" };
    let list;
    try {
      const env = envFor(record.configDir);
      list = rows ? rows(env, since, pass) : agentsCached(env, since, pass, filter);
    } catch (e) {
      return { state: "unknown", cause: `claude agents failed: ${(e as Error)?.message ?? e}` };
    }
    const row = rowFor(list, { bgId: record.bgId, sessionId: record.sessionId });
    return row && Number.isInteger(row.pid) && (row.pid as number) > 0
      ? { state: "live", pid: row.pid as number, status: row.status, waitingFor: row.waitingFor }
      : { state: "gone" };
  },
  /** `CLAUDE_CONFIG_DIR=<dir> claude attach <bgId>` (`env -u CLAUDE_CONFIG_DIR …` for the default). */
  attachLine(record) {
    if (!record.bgId) return null;
    return `${claudeEnvPrefix(choiceOf(record.configDir))}${shWord(claudeBin())} attach ${shWord(record.bgId)}`;
  },
  /** The config folder's rows, one `agents --json` a pass (throws when the read fails). */
  rows(configDir, { since, pass, filter } = {}) {
    return agentsCached(envFor(configDir), since, pass, filter);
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
