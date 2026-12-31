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
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { shWord } from "../../config/host.ts";
import {
  processOf,
  processProbe,
  processesOf,
  runs,
  sleep,
  startOf,
  workingIn,
} from "../../shared/processes.ts";
import { inRound, tickSpan } from "../../shared/tick-memo.ts";
import { Refusal, waitDeadline } from "../adapter.ts";
import {
  CLAUDE,
  CLAUDE_DIR,
  claudeBin,
  claudeEnv,
  claudeEnvPrefix,
  claudeHome,
  claudeName,
  claudeState,
  defaultHome,
  trustFolder,
} from "../claude/home.ts";
import { account } from "../claude/login.ts";
import { CLAUDE_FAMILIES } from "../hook-input.ts";
import { POST_EVENTS, dropSettings, launchSettings, markForPosts } from "../claude/settings.ts";
import { version } from "../claude/version.ts";
import { launchWords, remoteName, startWords } from "../claude/words.ts";
import { wrote } from "../claude/wrote.ts";
import type {
  Adapter,
  Launch,
  LaunchFound,
  Launched,
  LeftLaunch,
  RunnerRecord,
  RunnerState,
} from "../adapter.ts";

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

/**
 * What Claude Code gives the shells of a session (RISA-1187), and clears itself when it starts a fresh
 * one: a claude started with them takes itself for that session's subprocess, its parent's child in its
 * lineage, its transcript saving off or not one --continue picks. The account (CLAUDE_CONFIG_DIR) and
 * the settings variables (CLAUDE_CODE_USE_BEDROCK, …) are none of them.
 */
const SESSION_VARS: readonly string[] = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "AI_AGENT",
  "TRACEPARENT",
  ...[
    "SESSION_ID",
    "CHILD_SESSION",
    "SESSION_ATTENDED",
    "CHILD_NOTES_DIR",
    "LAUNCHED_BY_SESSION_IDS",
    "BRIDGE_SESSION_ID",
    "BRIDGE_CHILD_HELD_TO_AUTO",
    "MESSAGING_SOCKET",
    "MESSAGING_TOKEN",
    "STARTER_MAY_HOLD_CONNECTOR_FILE",
    "CHROME_MCP_ORG_DENIED",
    "EVAL_INTERVIEW_SESSION",
    "HOST_WORKTREE",
    "HOST_WORKTREE_FENCE",
  ].map((name) => `CLAUDE_CODE_${name}`),
];

/** Its models' names: an alias or a full `claude-…` id, each with an optional bracketed suffix (`opus[1m]`). */
const MODEL = new RegExp(
  `^(${CLAUDE_FAMILIES.join("|")}|claude-[A-Za-z0-9][A-Za-z0-9._-]*)(\\[[A-Za-z0-9]+\\])?$`,
);

/** The settings file a background session NAME is launched with, among its FILES. */
const settingsFileOf = (files: string, name: string) => join(files, `${name}.settings.json`);

/** The environment LAUNCH's claude runs under: its own, on its account. */
const envOf = ({ env, account: on }: Launch): NodeJS.ProcessEnv =>
  claudeEnv(env, on ? { dir: on.dir, from: "" } : null);

/** Has LAUNCH's folder trusted by the account it runs on, ENV's, said aloud when it can't be: the start goes on. */
function trust(
  { cwd, project, trusted }: Pick<Launch, "cwd" | "project" | "trusted">,
  env: NodeJS.ProcessEnv,
) {
  const failed = trusted ? trustFolder(cwd, { main: project, state: claudeState(env) }) : null;
  if (failed)
    console.error(`providers: ${failed}; the session starts, and may stop on Claude Code's trust dialog`);
}

/**
 * LAUNCH's words after its settings. A list goes in one word (`--tools=a,b`), so it never takes the
 * prompt after it; a person's own words come first, so a list of theirs ends at the next flag; the
 * agents come after the prompt.
 */
function wordsOf(launch: Launch, id?: string): string[] {
  const { plugin, tools, permissionMode, model, remote, display, conversation: c, agents, prompt } = launch;
  const flag = (name: string, value: string | undefined) => (value ? [name, value] : []);
  const list = (name: string, of: readonly string[] | undefined) => (of ? [`${name}=${of.join(",")}`] : []);
  return [
    ...(launch.words ?? []),
    // With no conversation named, it must not take the prompt for one.
    ...(c && "resume" in c && !c.resume ? ["--resume"] : []),
    ...flag("--plugin-dir", plugin),
    ...list("--allowedTools", tools?.allowed),
    ...list("--tools", tools?.only),
    ...flag("--session-id", id ?? (c && "id" in c ? c.id : undefined)),
    ...flag("--permission-mode", permissionMode),
    ...flag("--model", model),
    ...flag("--remote-control", remote),
    ...flag("--name", display),
    ...(c && "last" in c ? ["--continue"] : []),
    ...flag("--resume", c && "resume" in c ? c.resume : undefined),
    ...(prompt ? [prompt] : []),
    ...(agents ? ["--agents", JSON.stringify(agents)] : []),
  ];
}

/** The choice for a recorded config folder: the default unsets the variable. */
const choiceOf = (dir: string | undefined) =>
  !dir || dir === defaultHome() ? { dir: null, from: "record" } : { dir, from: "record" };

/** The env a claude runs under for a record's config folder. */
const envFor = (configDir: string | undefined): NodeJS.ProcessEnv =>
  claudeEnv(process.env, choiceOf(configDir));

/** The config folder a claude with ENV uses. */
const configDirOf = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CLAUDE_CONFIG_DIR || defaultHome(env);

/** Whether ROW is the job of BGID, the short id `--bg` printed. */
const isJob = (row: AgentRow, bgId: string) => typeof row.id === "string" && row.id.startsWith(bgId);

/** The background row of `agents --json` for BGID, else SESSIONID, else NAME (with a BGID, never one whose row says another id); null. Pure. */
export function rowFor(rows: unknown, { bgId, sessionId, name }: Want): AgentRow | null {
  if (!Array.isArray(rows)) return null;
  const bg = (rows as AgentRow[]).filter((r) => r && typeof r === "object" && r.kind === "background");
  if (bgId) {
    const byBg = bg.find((r) => isJob(r, bgId));
    if (byBg) return byBg;
  }
  if (sessionId) {
    const byId = bg.find((r) => r.sessionId === sessionId);
    if (byId) return byId;
  }
  if (name) return bg.find((r) => r.name === name && !(bgId && r.id)) ?? null;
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

/**
 * claude ARGS under ENV, at most TIMEOUT ms when given: { code, out } (stdout and stderr together). Each
 * starts, ends or removes a session, so the rows kept from before it are dropped.
 */
function claude(args: string[], env: NodeJS.ProcessEnv, timeout?: number): { code: number; out: string } {
  rowsRead.delete(env.CLAUDE_CONFIG_DIR ?? "");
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

/** How long one `agents --json` may take. */
const AGENTS_MS = 15_000;

/** How often this process has asked `agents --json` for a config folder's rows, by the folder ("": the default). */
const asked = new Map<string, number>();
const countAsk = (env: NodeJS.ProcessEnv) => {
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  asked.set(key, (asked.get(key) ?? 0) + 1);
};

/** `agents --json`'s rows under ENV; throws when the call fails or its output doesn't parse. */
function agentsStrict(env: NodeJS.ProcessEnv): unknown {
  countAsk(env);
  const r = spawnSync(claudeBin(env), ["agents", "--json"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: AGENTS_MS,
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
/** How long it serves the rounds after its own (shared/tick-memo.ts), each read about a second of processor time (RISA-5647). */
const ROUNDS_TTL_MS = 60_000;
/**
 * Each config folder's last read; SPAN: the dispatcher tick's it was made in (shared/tick-memo.ts), null for none;
 * BEFORE: the good reads before it, from the last one of an earlier round on, made AT; undefined for none.
 */
type Listing = {
  at: number;
  span: object | null;
  rows?: unknown;
  error?: unknown;
  before?: { at: number; reads: unknown[] };
};
const rowsRead = new Map<string, Listing>();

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

/** What a read made in SPAN has before it, HIT the one it replaces: one of the same round only adds to what that had. */
function readsBefore(hit: Listing | undefined, span: object | null): Listing["before"] {
  if (!hit?.rows) return hit?.before;
  if (!inRound() || hit.span !== span) return { at: hit.at, reads: [hit.rows] };
  return hit.before && { at: hit.before.at, reads: [...hit.before.reads, hit.rows] };
}

/**
 * agentsStrict's runningRows, the result (rows or failure) kept per config folder: ROWS_TTL_MS, or
 * PASS_TTL_MS for a record of the pass it was made in (PASS, its start). In a dispatcher's tick the rows
 * serve until it ends or acts on a session, however long (RISA-5272), and none from before that is used; a
 * failure is kept no longer than ever. `state` believes a live row only while its pid runs, and says gone
 * only by a read made since its record's pass began. A session the daemon drops during a tick whose pid runs on
 * under a child (RISA-3458) reads live until then: only a new read could tell it from a live one, so its
 * reopening waits for the next tick. A read made before SINCE is not used. In a round (shared/tick-memo.ts, RISA-5652) the
 * rows serve all of it too, a failure as well: an account whose read fails is unknown for the round, not asked again.
 * Rows read well serve the rounds after it too, for ROUNDS_TTL_MS (RISA-5647): `state` still looks at a live row's pid each
 * time, and asks again at once when it is gone; one whose row is missing or older than its launch is asked about anew (speaksFor).
 */
function agentsCached(env: NodeJS.ProcessEnv, since?: number, pass?: number): unknown {
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  let hit = rowsRead.get(key);
  const ttl = hit && pass !== undefined && hit.at >= pass ? PASS_TTL_MS : ROWS_TTL_MS;
  const span = tickSpan();
  const kept = (h: NonNullable<typeof hit>) => {
    const age = Date.now() - h.at;
    if (inRound() && h.span !== span) return !h.error && age <= ROUNDS_TTL_MS;
    return (span === null || h.span === span) && ((span !== null && (!h.error || inRound())) || age <= ttl);
  };
  if (!hit || !kept(hit) || (since !== undefined && hit.at < since)) {
    hit = { at: Date.now(), span, before: readsBefore(hit, span) };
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

/** A read of ENV's config folder kept for agentsCached, made while others run. */
async function agentsAhead(env: NodeJS.ProcessEnv): Promise<void> {
  const at = Date.now();
  const key = env.CLAUDE_CONFIG_DIR ?? "";
  // An older read never stands in for this one, should it fail.
  rowsRead.delete(key);
  countAsk(env);
  try {
    const { stdout } = await promisify(execFile)(claudeBin(env), ["agents", "--json"], {
      env,
      encoding: "utf8",
      timeout: AGENTS_MS,
    });
    rowsRead.set(key, { at, span: tickSpan(), rows: runningRows(JSON.parse(stdout)) });
  } catch (e) {
    // fallback: nothing kept, so the first record asked about reads it again, and is unknown if that fails too
    console.error(
      `providers: claude agents failed, asked again: ${firstLine((e as Error)?.message ?? `${e}`)}`,
    );
  }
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
  const fields = recordFields({ ...row, id: row.id ?? bgId ?? undefined }, startedMs, configDirOf(env));
  return bgId && isJob(row, bgId) ? fields : { ...fields, guessed: true };
}

/** How long after a session's start its row is surely there: its recorded start is ps's, whole seconds. */
const ROW_SETTLED_MS = 5000;

/**
 * From when on a read of the rows says whether RECORD's session is gone: AT, its record's read. In a round it is a while
 * after the session's start, so one read serves every record of a session that ran by then, whenever each is read, and a
 * younger one is asked about anew, and is unknown while no read is that late (RISA-5652). A start after AT by more is
 * no start to go by.
 */
function saysFrom(record: RunnerRecord, at: number): number {
  const started = inRound() ? Date.parse(record.started ?? "") : NaN;
  return Number.isNaN(started) || started > at + ROW_SETTLED_MS ? at : started + ROW_SETTLED_MS;
}

/**
 * What a session no listing shows running is: gone; but in a round, unknown while the account's last listing was
 * made sooner after the session's start than its row is surely there, whatever that listing said of it (RISA-5652).
 */
function goneOf(record: RunnerRecord, at: number): RunnerState {
  const listed = rowsRead.get(envFor(record.configDir).CLAUDE_CONFIG_DIR ?? "")?.at;
  if (inRound() && record.bgId && listed !== undefined && listed < saysFrom(record, at))
    return {
      state: "unknown",
      cause: "it has only just started, and claude agents doesn't show it running yet",
    };
  return { state: "gone" };
}

/** The row of RECORD's bgId (else its sessionId) in LIST, with a pid that ran as LIST was read; null: none. */
function runningRow(list: unknown, record: RunnerRecord): AgentRow | null {
  const row = rowFor(list, { bgId: record.bgId, sessionId: record.sessionId });
  return row && Number.isInteger(row.pid) && (row.pid as number) > 0 ? row : null;
}

/**
 * Whether the kept rows of KEY, ROW the one that shows RECORD running, may speak for it: any do but, in a round, an earlier
 * round's (RISA-5647). Those must be of a time its row was surely there, or they are of the launch before it. And where they
 * don't show it, neither may an earlier round's read before them, of such a time too, nor any since: the daemon may have
 * been moving it just then, so the next round asks once more.
 */
function speaksFor(key: string, record: RunnerRecord, row: AgentRow | null): boolean {
  const hit = rowsRead.get(key);
  if (!inRound() || !hit || hit.span === tickSpan()) return true;
  const from = saysFrom(record, Date.now());
  if (hit.at < from) return false;
  if (row) return true;
  return !!hit.before && hit.before.at >= from && !hit.before.reads.some((rows) => runningRow(rows, record));
}

/** The daemon's row of RECORD's bgId (else its sessionId), from the kept read of its config folder. */
function rowState(record: RunnerRecord, since?: number, pass?: number): RunnerState {
  if (!record?.bgId) return { state: "gone" };
  const env = envFor(record.configDir);
  let row;
  try {
    row = runningRow(agentsCached(env, since, pass), record);
    if (!speaksFor(env.CLAUDE_CONFIG_DIR ?? "", record, row))
      row = runningRow(agentsCached(env, Date.now(), pass), record);
  } catch (e) {
    return { state: "unknown", cause: `claude agents failed: ${(e as Error)?.message ?? e}` };
  }
  return row
    ? { state: "live", pid: row.pid as number, status: row.status, waitingFor: row.waitingFor }
    : { state: "gone" };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type LiveLaunch = Extract<LaunchFound, { state: "live" }>;

/** Whether ROW is the conversation the launch goes on with. */
const goesOn = (row: AgentRow, { own }: NonNullable<LeftLaunch["among"]>) => !!own && row.sessionId === own;

/** Whether ROW's session is the launch's: the conversation it goes on with, or, where it had none to, one that began since and has no record yet. */
const begunBy = (row: AgentRow, among: NonNullable<LeftLaunch["among"]>) =>
  goesOn(row, among) ||
  (among.own === undefined && (row.startedAt ?? 0) >= among.since && !among.taken.has(row.sessionId ?? ""));

/** Whether ROW is surely not the launch's: it says it began before, or another record has it. One that says neither may be. */
const surelyOther = (row: AgentRow, among: NonNullable<LeftLaunch["among"]>) =>
  !goesOn(row, among) &&
  ((typeof row.startedAt === "number" && row.startedAt < among.since) ||
    (!!row.sessionId && among.taken.has(row.sessionId)));

/**
 * The background session working in the launch's folder. The daemon that runs it says which session
 * it is, and its account is whichever of HOMES has its row; the launch's id is in its settings file.
 */
function find({ name, cwd, files, homes, table, among, cwds }: LeftLaunch): LaunchFound {
  const settingsFile = settingsFileOf(files, name);
  const mine = [...table]
    .filter(([, p]) => adapter.ours(p.args, { background: true }) && !adapter.service(p.args))
    .map(([pid]) => pid);
  const { live, unread } = workingIn(cwd, mine, cwds);
  if (!live.length)
    return unread.length
      ? { state: "unknown", cause: `the folder of claude pid ${unread.join(", ")} couldn't be read` }
      : { state: "none" };
  const failed: string[] = [];
  const found: LiveLaunch[] = [];
  // Of those whose folder can't be read, the ones a row shows to be older, or another record's: not the launch's.
  const others = new Set<number>();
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
    if (among) for (const r of rows) if (surelyOther(r, among)) others.add(r.pid as number);
    const its = rows.filter(
      (r) => r.kind === "background" && live.includes(r.pid as number) && (!among || begunBy(r, among)),
    );
    for (const row of its) {
      const proc = processOf(row.pid as number);
      if (!proc) continue;
      const settings = existsSync(settingsFile)
        ? (JSON.parse(readFileSync(settingsFile, "utf8")) as { env?: Record<string, string> })
        : null;
      const it: LiveLaunch = {
        state: "live",
        pid: row.pid as number,
        fields: {
          ...recordFields(row, proc.startedMs, home),
          launchId: settings?.env?.RISA_SESSION_ID,
          settingsFile,
          cli: undefined,
        },
      };
      if (!among) return it;
      if (!found.some((f) => f.pid === it.pid)) found.push(it);
    }
  }
  // Two begun at once in a shared folder, on whichever accounts: which is the launch's can't be told.
  if (found.length > 1)
    return { state: "unknown", cause: `${found.length} new claude sessions work in ${cwd}` };
  const unsure = among ? unread.filter((pid) => !others.has(pid)) : [];
  if (unsure.length)
    return { state: "unknown", cause: `the folder of claude pid ${unsure.join(", ")} couldn't be read` };
  const why = failed.length ? ` (${failed.join("; ")})` : "";
  // One found while an account couldn't be read isn't surely the launch's: that account may hold it.
  if (found[0] && !failed.length) return found[0];
  // One opened again may have come up as a new conversation, its row or its record still to come.
  const untold = among && among.own !== undefined ? live.filter((pid) => !others.has(pid)) : [];
  if (untold.length)
    return {
      state: "unknown",
      cause: `whose claude pid ${untold.join(", ")} in ${cwd} is can't be told${why}`,
    };
  // The folder's other sessions are no sign of this launch; an account that couldn't be read may hold it.
  if (among)
    return failed.length ? { state: "unknown", cause: `claude agents failed${why}` } : { state: "none" };
  return {
    state: "unknown",
    cause: `claude pid ${live.join(", ")} works in ${cwd}, with no background row${why}`,
  };
}

/** Claude Code's background sessions. */
export const adapter: Adapter = {
  id: CLAUDE,
  label: "Claude",
  postEvents: POST_EVENTS,
  wrote,
  account,
  sessionVars: SESSION_VARS,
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
    accounts: true,
    agents: true,
    permissionMode: true,
    posts: true,
    background: true,
    lastMessage: false,
  },
  models: { runs: (name) => MODEL.test(name), named: ["opus", "sonnet", "haiku", "fable"] },
  // It runs a start of any shape.
  refusal: () => null,
  // Its accounts' logins and limits are read apart (login-refusals.ts, usage), and nothing stands in for it.
  outage: () => null,
  words: launchWords,
  startWords,
  remoteName,
  command: (background, env) => `${claudeBin(env)}${background ? " --bg" : ""}`,
  version,
  /** `claude --settings <json> …`, on the launch's account. */
  terminal(launch) {
    const env = envOf(launch);
    for (const name of SESSION_VARS) delete env[name];
    trust(launch, env);
    const settings = JSON.stringify(launchSettings(launch, env, { background: false }));
    return { args: [claudeBin(env), "--settings", settings, ...wordsOf(launch)], env };
  },
  /** `claude --bg --settings <file> …`, then its row. The file is the launch's own, written among its files. */
  launch(launch) {
    const { name, display, launchId, files } = launch;
    const env = envOf(launch);
    const out = account.refusal(env[CLAUDE_DIR] ?? null);
    if (out) throw new Refusal(out);
    trust(launch, env);
    const settingsFile = settingsFileOf(files, name);
    const settings = launchSettings(launch, env, { background: true });
    mkdirSync(files, { recursive: true });
    writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
    // --session-id: ignored by --bg since 2.1.340 (RISA-3012) and read by nothing here.
    const args = ["--bg", "--settings", settingsFile, ...wordsOf(launch, launchId)];
    return { ...start(name, args, { name: display }, env), settingsFile };
  },
  /**
   * `claude --bg --resume <sessionId> "<prompt>"` only, under the record's config folder: any other flag
   * starts a copy without the session's saved options. Its settings file is made to take posts first.
   */
  resume(record, prompt) {
    const name = record.name ?? String(record.sessionId);
    if (!record.sessionId) throw new Refusal(`${name} has no session to resume`);
    const out = account.refusal(record.configDir || null);
    if (out) throw new Refusal(out);
    const { cwd, project } = record;
    if (cwd) trust({ cwd, project, trusted: true }, envFor(record.configDir));
    if (record.settingsFile && record.posts) markForPosts(record.settingsFile, record.posts);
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
      fresh,
      probe = processProbe,
      read = (r: RunnerRecord, opts?: { since?: number }) => rowState(r, opts?.since, pass),
    } = {},
  ) {
    // Of one pass, one listing made since it began is fresh for all its records.
    const asked = fresh ? { since: pass ?? Date.now() } : undefined;
    if (held) {
      const kept = { state: "live" as const, pid: record.pid as number };
      if (!record.bgId) return kept;
      let first = read(record, asked);
      // A kept row of another process, ended since: the row is no word of this one (RISA-5647).
      if (inRound() && first.state === "live" && first.pid !== record.pid) {
        const listed = probe(first.pid);
        if (listed.state === "unknown") return listed;
        if (listed.state === "gone") first = read(record, { since: Date.now() });
      }
      if (first.state !== "gone") return first.state === "live" ? { ...kept, listed: first.pid } : first;
      const again = read(record, { since: saysFrom(record, pass ?? Date.now()) });
      if (again.state === "live") return { ...kept, listed: again.pid };
      return again.state === "gone" ? goneOf(record, pass ?? Date.now()) : again;
    }
    // A read this call makes itself is fresh, so the second one reads again only past a kept read.
    const start = Date.now();
    let row = read(record, asked);
    for (let again = true; ; again = false) {
      if (row.state === "unknown") return row;
      if (row.state === "live") {
        const now = probe(row.pid);
        if (now.state === "unknown") return now;
        if (now.state === "running") return { ...row, startedMs: now.proc.startedMs };
      }
      if (!again) return goneOf(record, Math.min(start, pass ?? start));
      row = read(record, {
        since: row.state === "live" ? start : saysFrom(record, Math.min(start, pass ?? start)),
      });
    }
  },
  async readAhead(records) {
    const envs = records.filter((r) => r.bgId).map((r) => envFor(r.configDir));
    const folders = new Map(envs.map((env) => [env.CLAUDE_CONFIG_DIR ?? "", env]));
    await Promise.all([...folders.values()].map(agentsAhead));
  },
  listings: () => new Map(asked),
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
  /**
   * `--resume <id>` (`-r`, `--session-id`, or `=<id>`; the id, or its transcript's path `…/<id>.jsonl`,
   * RISA-4608), as the daemon resumes a session (RISA-4166); else CLAUDE_CODE_SESSION_ID.
   */
  conversationOf(args, env) {
    const words = (args ?? "").trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const m = /^(--resume|-r|--session-id)(?:=(.+))?$/.exec(words[i] as string);
      const id = m ? basename(m[2] ?? words[i + 1] ?? "", ".jsonl") : undefined;
      if (id && /^[0-9a-f][0-9a-f-]{7,}$/i.test(id)) return id;
    }
    return env.CLAUDE_CODE_SESSION_ID || null;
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
  oneShot({ prompt, model, agents, agent, permissionMode, only, drops = [], alone, env = process.env }) {
    const dropped = dropSettings(drops, claudeHome(env));
    return [
      claudeBin(env),
      "-p",
      ...(model ? ["--model", model] : []),
      ...(only ? [`--tools=${only.join(",")}`] : []),
      ...(alone ? ["--strict-mcp-config", "--no-session-persistence"] : []),
      ...(dropped ? ["--settings", JSON.stringify(dropped)] : []),
      ...(agent ? ["--agents", JSON.stringify(agents), "--agent", agent] : []),
      ...(permissionMode ? ["--permission-mode", permissionMode] : []),
      ...(prompt === null ? [] : [prompt]),
    ];
  },
};
