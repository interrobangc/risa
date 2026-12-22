#!/usr/bin/env node
// Named backlog sessions on request. A session can't open one from its own
// shell, so it files a request and the dispatcher's next tick opens it.
//
//   session request backlog|researcher|task <name> [--brief <file>] [--model <m>]
//   session requests [--json]     pending ones, then those settled in the last day
//   session wait <rN> [--timeout s]   until the start watch confirms the request's
//                                 session (exit 0), refused, failed or cancelled (1), or the timeout (2)
//   session cancel <rN> [--why <text>]   withdraws a pending request not yet being opened (RISA-3766)
//
// One JSON file per request in the main checkout's .loops/.requests
// (RISA_REQUESTS_DIR): { id, kind, name, session (backlog-<name>), remote
// (`backlog - <name>`), role (researcher or task, absent for a plain backlog
// session: either role still runs as a backlog-kind session, so the cap, the
// drain and tidy read it as one), model (sonnet for a task, else opus), brief
// (a task's is required), from, requestedAt, state (pending, opened,
// refused, failed: opened, but its session never started, or cancelled:
// withdrawn by its requester), why, noticeFailed
// (why the requester's notice couldn't post), doneAt, openingAt (stamped before
// the opener runs), retried (1 once the start watch reopened it), confirmedAt
// (when its session was seen started), tellFailed (why the coordinator's mailbox
// message couldn't send), liveToldAt (when the coordinator was told a refused
// request's session came up after all) }; a file without the last five reads as
// before. A request from the coordinator (`from` coordinator) that is refused or
// fails is also told to its mailbox (coordinatorText, through message.ts's send:
// the dispatcher's steps), since it reads no board notice (RISA-2230). Ids are r1, r2, … and never reused: the high-water mark is
// notices.ts's (.seq.d/ files that only move up; an old .seq still reads), so
// two requests filed together can't lower it. A brief is
// copied into the store when the request is filed, so the requester's file can
// go; it is deleted with its request, a day after that settled. A task whose brief
// names a plan edit (`Plan edit: <topic> slice <n>, <Field>: <value>`, or `… adds:
// <text>`) that the topic's plan (the store's current copy) already holds is not
// filed: one line says so (fileRequest, RISA-3098).
//
// requestDecision is pure: the facts in, what this tick does with the oldest
// pending request out; dispatch.mjs gathers and acts. The limit
// (RISA_MAX_BACKLOG_SESSIONS, 4) counts every live backlog-kind session:
// recorded, rotating within the grace, opened by hand (a claude process under a
// backlog Remote Control name), or just opened and not up yet. With the repo's
// work switch off (machine.ts, the dispatcher's facts.work) a pending request
// is refused, saying so, and nothing opens. A request whose session is up
// already (a live record or process of its name) is served by it: settled opened
// and confirmed, nothing opened (RISA-4453). A pause doesn't hold one: a request
// is a session asked for by name, not topic work (RISA-2547); the usage limit
// and another machine's home still do (the tick's own gates).
//
// On the hub (fleet-state-4, RISA-1532): a hub-backed project (store/served.ts servedFromHub,
// its config the one of the checkout holding DIR, `<main>/.loops/.requests`, else the loaded
// config when RISA_REQUESTS_DIR names DIR) keeps its requests as hub rows (store/hub-requests.ts),
// never files: each carries the machine that filed it, ids come from the hub's sequence, and the
// brief's text is in the row; the opener (stampRequest) writes it to `<id>.md` in the folder's
// sibling .request-briefs when it opens. A change the folder makes under withRequestLock is one
// compare-and-set on the row's state and change time; a loser rereads the row and acts on what
// it finds. readRequests (the opener's and the start watch's) returns only this machine's rows,
// readAllRequests (status, `session requests`) every machine's. A hub that can't answer throws
// RequestsDown: writes retry a brief outage first (hub-retry.ts), and nothing falls back to a file.
import { ConfigError, configIn, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import {
  copyFileSync,
  linkSync,
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { type RetryOpts, connectFailure, withRetry } from "../landing/hub-retry.ts";
import { defaultHub, thisMachine, unserved } from "../store/live-backend.ts";
import { servedFromHub } from "../store/served.ts";
import type { RequestRow } from "../store/hub-requests.ts";
import { isMain } from "../shared/is-main.mjs";
import { scriptLoops } from "./release-script.ts";
import { CAPTAINS, CAPTAIN_SESSION } from "./captain.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import { MACHINE_TAG, PERSONA_TAG, START_GRACE_MS, workOffWhy } from "../dispatch/keep-alive.ts";
import { MAX_TEXT, oneLine, raiseSeq, readSeq } from "../asks/notices.ts";
import { CLAUDE } from "../config/host.ts";
import { processTable } from "../shared/processes.ts";
import {
  ancestorClaude,
  claudeName,
  ROTATING_GRACE_MS,
  START_CONFIRM_MS,
  readRecord,
  readRecords,
  recordLive,
  recordOfClaude,
  runs,
} from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";
import { sessionStart } from "./start-reading.ts";

export const DEFAULT_MAX_BACKLOG_SESSIONS = 4;
/** The model a requested session runs on unless --model names another (prd.sh's agent_model). */
export const DEFAULT_REQUEST_MODEL = "opus";
/** A task's model unless --model names another: a short known run. */
export const DEFAULT_TASK_MODEL = "sonnet";
/** The roles a backlog-kind session can be requested in; none is a plain backlog session. */
export const ROLES = ["researcher", "task"] as const;
/** How long an opened request's session has to be confirmed started, from its openingAt (sessions.ts's). */
export { START_CONFIRM_MS };
/** How often `session wait` reads the request and its session's record. */
const WAIT_POLL_MS = 1000;
/** How long a settled request stays listed. */
export const KEEP_SETTLED_MS = 24 * 3600_000;
const MAX_NAME = 40;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MODEL = /^[A-Za-z0-9._[\]-]+$/;
const ID_FILE = /^r(\d+)\.json$/;

export class RequestError extends Error {}

const USAGE = `usage: ${toolCmd.prd} session start | ${toolCmd.prd} session request backlog|researcher|task <name> [--brief <file>] [--model <m>] | ${toolCmd.prd} session requests [--json] | ${toolCmd.prd} session wait <rN> [--timeout s] | ${toolCmd.prd} session cancel <rN> [--why <text>]`;

export type SessionRequest = {
  id: string;
  kind: "backlog";
  name: string;
  session: string;
  remote: string;
  role?: "researcher" | "task";
  model: string;
  brief: string | null;
  from: string | null;
  requestedAt: string;
  state: "pending" | "opened" | "refused" | "failed" | "cancelled";
  why?: string;
  noticeFailed?: string;
  doneAt?: string;
  openingAt?: string;
  retried?: number;
  confirmedAt?: string;
  tellFailed?: string;
  liveToldAt?: string;
  /** the machine that filed it (a hub-backed project's only) */
  machine?: string;
};
export type RequestSession = {
  name: string;
  kind?: string;
  live: boolean;
  rotating?: boolean;
  rotatingAt?: number | string | null;
};

export const validName = (name: unknown) =>
  typeof name === "string" && name.length <= MAX_NAME && NAME.test(name);
export const sessionNameOf = (name: string) => `backlog-${name}`;
export const remoteNameOf = (name: string) => `backlog - ${name}`;

const idOf = (r: { id: string }) => Number(r.id.slice(1));
const tmpName = (dir: string) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
const gone = (file: string) => {
  try {
    unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
};
const fileNames = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

/** A hub-backed project's requests can't be reached: the hub is down or below its migration. */
export class RequestsDown extends Error {
  constructor(message: string, opts?: ErrorOptions) {
    super(message, opts);
    this.name = "RequestsDown";
  }
}

type HubCall = (op: string, args?: any) => any;
/** A hub-backed project's requests: ONCE tries a call once, SURE rides out a brief outage. */
type Hub = { project: string; machine: string; once: HubCall; sure: HubCall };

let hubRetry: RetryOpts = {};
/** Sets the hub writes' retry (hub-retry.ts RetryOpts): for tests only. */
export const requestHubRetry = (opts: RetryOpts) => void (hubRetry = opts);

/**
 * The config of DIR's project: the checkout holding it (`<main>/.loops/.requests`), else the
 * loaded config when RISA_REQUESTS_DIR names DIR; null when there is none.
 */
function requestConfigOf(dir: string, env: NodeJS.ProcessEnv) {
  const loops = dirname(resolve(dir));
  if (basename(resolve(dir)) === ".requests" && basename(loops) === ".loops") {
    const file = configIn(dirname(loops));
    return file ? loadConfig({ path: file, env }).config : null;
  }
  if (!env.RISA_REQUESTS_DIR || resolve(env.RISA_REQUESTS_DIR) !== resolve(dir)) return null;
  try {
    return loadConfig({ env }).config;
  } catch (e) {
    // fallback: no project config found is no project, so its requests are the folder's
    if (e instanceof ConfigError) return null;
    throw e;
  }
}

/** The hub of DIR's project when it is hub-backed, else null (its folder). */
function hubOf(dir: string, env: NodeJS.ProcessEnv = process.env): Hub | null {
  const config = requestConfigOf(dir, env);
  if (!config || !servedFromHub({ config, env })) return null;
  const project = storeNameOf(config);
  const guard =
    (c: HubCall): HubCall =>
    (op, args) => {
      try {
        return c(op, { project, ...args });
      } catch (e) {
        if (unserved(e))
          throw new RequestsDown(
            `${project}'s session requests are on the hub, and the hub can't be asked (${
              e instanceof Error ? e.message : String(e)
            })`,
            { cause: e },
          );
        throw e;
      }
    };
  const call = defaultHub(env);
  return {
    project,
    machine: thisMachine(env),
    once: guard(call),
    sure: guard(withRetry(call, { what: `${project}'s session requests on the hub`, ...hubRetry })),
  };
}

/** Where the opener writes a hub request's brief: DIR's sibling .request-briefs. */
const briefsOf = (dir: string) => join(dirname(resolve(dir)), ".request-briefs");

/** A hub row as a request: its brief the file the opener writes, its filing machine. */
function fromRow(dir: string, row: RequestRow): SessionRequest {
  const { briefText, ...r } = row.record as Record<string, unknown>;
  return {
    ...(r as SessionRequest),
    brief: typeof briefText === "string" ? join(briefsOf(dir), `${row.id}.md`) : null,
    machine: row.machine,
  };
}

const byRequested = (a: SessionRequest, b: SessionRequest) =>
  Date.parse(a.requestedAt) - Date.parse(b.requestedAt) || idOf(a) - idOf(b);

/** A row gone, as the folder's missing file reads to its callers (ENOENT). */
const noRow = (id: string) => Object.assign(new RequestError(`no request ${id}`), { code: "ENOENT" });

/**
 * One change of row ID on the hub: NEXT maps the row's record (its brief's text kept) to its
 * next, or null to leave it; then one compare-and-set on the state and change time read. A
 * loser rereads and asks NEXT again. OWN: only this machine's row (the opener's and the
 * watch's acts); else any machine's. Returns the written request, or null when NEXT left it.
 */
function changeRow(
  hub: Hub,
  dir: string,
  id: string,
  next: (record: any) => Record<string, unknown> | null,
  { own = true }: { own?: boolean } = {},
): SessionRequest | null {
  for (let tries = 0; ; tries++) {
    const [row] = hub.sure("requests.list", { id, ...(own ? { machine: hub.machine } : {}) }) ?? [];
    if (!row) throw noRow(id);
    const record = next(row.record);
    if (record === null) return null;
    const r = hub.sure("requests.change", { id, state: row.state, changedAt: row.changedAt, record });
    if (r?.won) return fromRow(dir, r.row);
    if (tries >= 9)
      throw new RequestError(`request ${id} is busy (changed ten times as it was read); try again`);
  }
}

/** Deletes the hub's requests settled over KEEP_SETTLED_MS ago, and this machine's briefs as old. */
function pruneHub(hub: Hub, dir: string, now: number) {
  hub.sure("requests.prune", { before: new Date(now - KEEP_SETTLED_MS).toISOString() });
  const briefs = briefsOf(dir);
  for (const f of fileNames(briefs)) {
    const age = ageOf(join(briefs, f));
    if (age !== undefined && age > KEEP_SETTLED_MS) gone(join(briefs, f));
  }
}

/**
 * Every request of this machine, oldest first: on the hub only the rows it filed (the ones
 * it opens), in the folder every readable one. Writes nothing, so a dry run can use it.
 */
export function readRequests(dir: string): SessionRequest[] {
  const hub = hubOf(dir);
  if (hub)
    return (hub.once("requests.list", { machine: hub.machine }) ?? [])
      .map((row: RequestRow) => fromRow(dir, row))
      .sort(byRequested);
  return readFolder(dir);
}

/** Every machine's requests, oldest first (status and `session requests`); the folder's are readRequests'. */
export function readAllRequests(dir: string): SessionRequest[] {
  const hub = hubOf(dir);
  if (!hub) return readFolder(dir);
  return (hub.once("requests.list", {}) ?? []).map((row: RequestRow) => fromRow(dir, row)).sort(byRequested);
}

/** Request ID as it stands, any machine's, or null when there is none. */
export function readRequest(dir: string, id: string): SessionRequest | null {
  const hub = hubOf(dir);
  if (hub) {
    const [row] = hub.once("requests.list", { id }) ?? [];
    return row ? fromRow(dir, row) : null;
  }
  try {
    return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** The folder's every readable request, oldest first. */
function readFolder(dir: string) {
  const out: SessionRequest[] = [];
  for (const f of fileNames(dir)) {
    if (!ID_FILE.test(f)) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), "utf8")));
    } catch (e) {
      // A request gone since the listing is a lost race; any other unreadable one is never taken.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(
          `session-requests: request ${f} didn't read: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
  }
  return out.sort(byRequested);
}

/** Deletes requests settled over KEEP_SETTLED_MS ago, and their briefs. */
function prune(dir: string, now: number) {
  for (const r of readFolder(dir)) {
    if (r.state === "pending" || !(now - Date.parse(r.doneAt ?? "") > KEEP_SETTLED_MS)) continue;
    if (r.brief) gone(r.brief);
    gone(join(dir, `${r.id}.json`));
  }
}

/**
 * Files a request; returns it. The brief is copied in before the request
 * appears, so the dispatcher never sees a request whose brief isn't there yet.
 */
export function createRequest(
  dir: string,
  {
    name,
    role = null,
    brief = null,
    model = null,
    from = null,
    now = Date.now(),
  }: {
    name: string;
    role?: string | null;
    brief?: string | null;
    model?: string | null;
    from?: string | null;
    now?: number;
  },
) {
  if (!validName(name))
    throw new RequestError(`a session name is lowercase words and dashes, ${MAX_NAME} characters at most`);
  if (role && !ROLES.includes(role as any)) throw new RequestError(`not a role: ${role}. ${USAGE}`);
  if (role === "task" && !brief) throw new RequestError("a task request needs its steps: --brief <file>");
  if (model && !MODEL.test(model)) throw new RequestError(`not a model name: ${model}`);
  const hub = hubOf(dir);
  if (hub) {
    pruneHub(hub, dir, now);
    const record = {
      kind: "backlog",
      name,
      session: sessionNameOf(name),
      remote: remoteNameOf(name),
      ...(role ? { role } : {}),
      model: model || (role === "task" ? DEFAULT_TASK_MODEL : DEFAULT_REQUEST_MODEL),
      brief: null,
      ...(brief ? { briefText: readFileSync(brief, "utf8") } : {}),
      from: from || null,
      requestedAt: new Date(now).toISOString(),
      state: "pending",
    };
    return fromRow(dir, hub.sure("requests.create", { machine: hub.machine, record }));
  }
  mkdirSync(dir, { recursive: true });
  prune(dir, now);
  let stored = null;
  if (brief) {
    stored = join(dir, `brief-${now}-${process.pid}-${Math.random().toString(36).slice(2)}.md`);
    copyFileSync(brief, stored);
  }
  const numbers = fileNames(dir).flatMap((f: string) => {
    const m = ID_FILE.exec(f);
    return m ? [Number(m[1])] : [];
  });
  let n = Math.max(readSeq(dir), ...numbers) + 1;
  for (;;) {
    const record: SessionRequest = {
      id: `r${n}`,
      kind: "backlog",
      name,
      session: sessionNameOf(name),
      remote: remoteNameOf(name),
      ...(role ? { role: role as "researcher" | "task" } : {}),
      model: model || (role === "task" ? DEFAULT_TASK_MODEL : DEFAULT_REQUEST_MODEL),
      brief: stored,
      from: from || null,
      requestedAt: new Date(now).toISOString(),
      state: "pending",
    };
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    try {
      linkSync(tmp, join(dir, `${record.id}.json`));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      n++;
      continue;
    } finally {
      gone(tmp);
    }
    raiseSeq(dir, n);
    return record;
  }
}

/**
 * A plan edit a task's brief names (RISA-3098), on its own line:
 * `Plan edit: <topic> slice <n>, <Field>: <value>` (a field on the slice's fields line)
 * or `Plan edit: <topic> slice <n> adds: <text>` (text in the slice's section).
 */
export type PlanEdit = { topic: string; slice: number; field?: string; value?: string; adds?: string };
/** The topic's plan text (the store's current copy for a store topic), or null. */
export type PlanReader = (topic: string) => string | null;

const PLAN_EDIT =
  /^[\s>*-]*Plan edit:\s*`?([a-z0-9]+(?:-[a-z0-9]+)*)`?\s+slice\s+(\d+)\s*[,:·]?\s*(.+?)\s*$/im;
const unquote = (s: string) =>
  s
    .trim()
    .replace(/^`(.*)`$/, "$1")
    .replace(/^"(.*)"$/, "$1")
    .trim();

/** The plan edit BRIEF names, or null when it names none that reads as a field and value or added text. */
export function planEditOf(brief: string): PlanEdit | null {
  const m = PLAN_EDIT.exec(brief);
  if (!m) return null;
  const [, topic, n, rest] = m;
  const slice = Number(n);
  const adds = /^adds:\s*(.*)$/i.exec(rest);
  if (adds) {
    const text = unquote(adds[1]);
    return text ? { topic, slice, adds: text } : null;
  }
  const fv = /^([A-Z][A-Za-z]*(?: [A-Za-z]+)*):\s*(\S.*)$/.exec(unquote(rest));
  return fv ? { topic, slice, field: fv[1], value: unquote(fv[2]) } : null;
}

/**
 * Whether PLAN already holds EDIT: the slice's first non-blank line under its heading
 * (its fields line) has `<Field>: <value>` among its `·` parts, or the slice's section
 * (to the next heading at its level or above) contains the added text.
 */
export function planHolds(plan: string, edit: PlanEdit) {
  const lines = plan.split("\n");
  const head = new RegExp(`^(#{2,6})\\s+Slice\\s+${edit.slice}\\b`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return false;
  const level = (head.exec(lines[start]) as RegExpExecArray)[1].length;
  let end = start + 1;
  for (; end < lines.length; end++) {
    const h = /^(#{1,6})\s/.exec(lines[end]);
    if (h && h[1].length <= level) break;
  }
  const section = lines.slice(start + 1, end);
  if (edit.adds !== undefined) return section.join("\n").includes(edit.adds);
  const fields = section.find((l) => l.trim());
  return Boolean(fields?.split("·").some((p) => p.trim() === `${edit.field}: ${edit.value}`));
}

/** Where a skipped plan-edit check says so. */
type Warn = (line: string) => void;
const stderrLine: Warn = (line) => void process.stderr.write(`${line}\n`);

/**
 * The one line saying a task's plan edit is already in its plan, or null: BRIEF names
 * no edit that reads, the plan can't be read (WARN gets one line naming why), or it lacks the edit.
 */
export function heldEditLine(brief: string, readPlan: PlanReader, warn: Warn = stderrLine) {
  const edit = planEditOf(brief);
  if (!edit) return null;
  let plan: string | null;
  try {
    plan = readPlan(edit.topic);
  } catch (e) {
    // fallback: an unreadable plan files the task as before, saying the check never ran
    warn(
      `Plan-edit check skipped: ${edit.topic}'s plan could not be read (${oneLine(e instanceof Error ? e.message : String(e))}); the task is filed as before.`,
    );
    return null;
  }
  if (plan === null || !planHolds(plan, edit)) return null;
  const what =
    edit.adds !== undefined ? `adds "${clip(oneLine(edit.adds), 60)}"` : `${edit.field}: ${edit.value}`;
  return `Not requested: ${edit.topic}'s plan already holds the edit (slice ${edit.slice}, ${what}); no task opened.`;
}

/**
 * Files a request as createRequest does, except a task whose brief names a plan edit
 * READPLAN's plan already holds: nothing is filed, and `held` is the line saying so.
 */
export function fileRequest(
  dir: string,
  opts: Parameters<typeof createRequest>[1],
  readPlan?: PlanReader,
  warn: Warn = stderrLine,
): { request: SessionRequest } | { held: string } {
  if (opts.role === "task" && opts.brief && readPlan) {
    const held = heldEditLine(readFileSync(opts.brief, "utf8"), readPlan, warn);
    if (held) return { held };
  }
  return { request: createRequest(dir, opts) };
}

/**
 * Reads a topic's plan through the project's config (plan-home.ts planText: the store's
 * current copy for a store topic). A failure (no config that loads, an unreachable store,
 * a git error) throws from the reader, so heldEditLine names it and files the task as before.
 */
async function configPlanReader(): Promise<PlanReader> {
  try {
    const { loadConfig } = await import("../config/config.ts");
    const { planText } = await import("../../backlog/plan-home.ts");
    const { config } = loadConfig();
    const main = process.env.RISA_MAIN || process.cwd();
    return (topic) => planText(config, main, topic, "plan");
  } catch (e) {
    // fallback: no config that loads, so every read throws its error for heldEditLine to name
    return () => {
      throw e;
    };
  }
}

/** Writes a request's next form, atomically. */
function writeRequest(dir: string, file: string, next: object) {
  const tmp = tmpName(dir);
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
}

/** How long a request's lock is waited for before the act gives up (RISA-3790). */
export const LOCK_WAIT_MS = 50;
/** A lock older than this is a crashed holder's: it is removed and taken over. */
export const LOCK_STALE_MS = 5_000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Creates FILE exclusively: true when this call made it, false when it already exists. */
const createExcl = (file: string) => {
  try {
    closeSync(openSync(file, "wx"));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  }
};
/** FILE's age in ms by its mtime, or undefined once it is gone. */
const ageOf = (file: string) => {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

/** The errno code of E, a caught filesystem error. */
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/**
 * Removes TAKEOVER, a takeover lock read as stale, without ever removing a live one
 * another process made in its place (RISA-3800): it reads the file's inode and mtime
 * with one stat, moves it aside by rename (atomic, so one contender alone gets that
 * file) and checks the moved file's inode and mtime before it drops it: Linux reuses
 * a freed inode at once, and rename keeps mtime, which a stale file's sets more than
 * LOCK_STALE_MS before any live replacement's. A live replacement
 * taken by mistake is linked back (a newer one already there stays) and false is
 * returned (wait). True when the caller should try the lock again at once: the
 * stale one was dropped, or another process got there first. HOOKS.afterStale runs
 * between the stat and the rename, for tests only.
 */
function dropStaleTakeover(takeover: string, hooks?: { afterStale?: () => void }): boolean {
  let read;
  try {
    read = statSync(takeover);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return true;
    throw e;
  }
  if (Date.now() - read.mtimeMs <= LOCK_STALE_MS) return false;
  hooks?.afterStale?.();
  const aside = `${takeover}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    renameSync(takeover, aside);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return true;
    throw e;
  }
  const moved = statSync(aside);
  if (moved.ino === read.ino && moved.mtimeMs === read.mtimeMs) {
    gone(aside);
    return true;
  }
  try {
    linkSync(aside, takeover);
  } catch (e) {
    if (codeOf(e) !== "EEXIST") throw e;
  } finally {
    gone(aside);
  }
  return false;
}

/** True unless no process has PID (kill 0 says ESRCH); EPERM is a live process another user owns. */
const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (codeOf(e) === "ESRCH") return false;
    if (codeOf(e) === "EPERM") return true;
    throw e;
  }
};

/**
 * Removes the files dropStaleTakeover moved TAKEOVER aside to (`<takeover>.stale.<pid>.<hex>`)
 * whose pid is no longer alive: a taker killed between its rename and its check left them
 * (RISA-3801). No age test: an aside is a moved stale takeover, and a live taker holds its own
 * only between rename and check. Run under the takeover lock, so one process sweeps at a time;
 * a file another sweeper already removed is skipped (gone ignores ENOENT). AFTERLIST runs
 * between the listing and the removals, for tests only.
 */
function sweepStaleAsides(takeover: string, afterList?: () => void) {
  const prefix = `${basename(takeover)}.stale.`;
  const dir = dirname(takeover);
  const names = readdirSync(dir);
  afterList?.();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split(".")[0]);
    if (!Number.isInteger(pid) || pid <= 0 || pidAlive(pid)) continue;
    gone(join(dir, name));
  }
}

/**
 * Takes over LOCK, a lock read as stale, under its takeover lock (`<lock>.takeover`,
 * by exclusive create), so two processes that both read it stale can't each remove
 * the other's fresh one (RISA-3798): it re-reads LOCK's age and removes it only if
 * still older than LOCK_STALE_MS. True when the caller should try the lock again at
 * once; false when another process holds the takeover lock (wait for it). A takeover
 * lock older than LOCK_STALE_MS is a crashed taker's: it is moved aside by rename and
 * checked by inode and mtime before it is dropped, so a live replacement is never removed
 * (dropStaleTakeover, RISA-3800). Holding the takeover lock, it first sweeps asides a killed
 * taker left (sweepStaleAsides, RISA-3801). HOOKS is for tests only; production never passes it.
 */
export function takeOverStaleLock(
  lock: string,
  hooks?: { afterStale?: () => void; afterSweepList?: () => void },
): boolean {
  const takeover = `${lock}.takeover`;
  if (!createExcl(takeover)) return dropStaleTakeover(takeover, hooks);
  try {
    sweepStaleAsides(takeover, hooks?.afterSweepList);
    const age = ageOf(lock);
    if (age !== undefined && age > LOCK_STALE_MS) gone(lock);
  } finally {
    gone(takeover);
  }
  return true;
}

/**
 * Runs FN holding request ID's lock (`<id>.lock` in DIR, taken by exclusive create),
 * so a cancel and the dispatcher's opening stamp never both win (RISA-3790). Waits
 * up to LOCK_WAIT_MS for a live lock, then throws RequestError; takes over one older
 * than LOCK_STALE_MS, one process at a time (takeOverStaleLock); always removes its own lock.
 */
export function withRequestLock<T>(dir: string, id: string, fn: () => T): T {
  const lock = join(dir, `${id}.lock`);
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    if (createExcl(lock)) break;
    const age = ageOf(lock);
    if (age === undefined) continue;
    if (age > LOCK_STALE_MS && takeOverStaleLock(lock)) continue;
    if (Date.now() >= until) throw new RequestError(`request ${id} is busy (locked); try again`);
    pause(5);
  }
  try {
    return fn();
  } finally {
    gone(lock);
  }
}

/**
 * Stamps a request's openingAt (now), atomically: before the opener runs, so its session's
 * start can be told from an earlier one. Under the request's lock, it refuses (RequestError)
 * a request no longer pending: cancelled since the dispatcher read it. A pending request
 * already stamped is a stamp whose dispatcher died before the opener settled it: it is
 * stamped again, so it can't wedge the queue.
 */
export function stampRequest(dir: string, id: string, now = Date.now()) {
  const hub = hubOf(dir);
  if (hub) {
    let text: unknown;
    const stamped = changeRow(hub, dir, id, (current) => {
      if (current.state !== "pending")
        throw new RequestError(`request ${id} is no longer pending (${current.state})`);
      text = current.briefText;
      return { ...current, openingAt: new Date(now).toISOString() };
    }) as SessionRequest;
    // The opener's own copy of the brief, on its machine (no request file on the hub).
    if (typeof text === "string" && stamped.brief) {
      mkdirSync(briefsOf(dir), { recursive: true });
      const tmp = tmpName(briefsOf(dir));
      writeFileSync(tmp, text);
      renameSync(tmp, stamped.brief);
    }
    return stamped;
  }
  const file = join(dir, `${id}.json`);
  return withRequestLock(dir, id, () => {
    const current = JSON.parse(readFileSync(file, "utf8"));
    if (current.state !== "pending")
      throw new RequestError(`request ${id} is no longer pending (${current.state})`);
    const next = { ...current, openingAt: new Date(now).toISOString() };
    writeRequest(dir, file, next);
    return next;
  });
}

/** Settles a request as opened, refused, failed or cancelled, atomically. */
export function settleRequest(
  dir: string,
  id: string,
  {
    state,
    why,
    noticeFailed,
    confirmed = false,
    now = Date.now(),
  }: {
    state: "opened" | "refused" | "failed" | "cancelled";
    why?: string;
    noticeFailed?: string;
    /** opened and confirmed at once: served by its session already live (RISA-4453) */
    confirmed?: boolean;
    now?: number;
  },
) {
  const settled = (current: any) => ({
    ...current,
    state,
    ...(why ? { why } : {}),
    ...(noticeFailed ? { noticeFailed } : {}),
    ...(confirmed ? { confirmedAt: new Date(now).toISOString() } : {}),
    doneAt: new Date(now).toISOString(),
  });
  const hub = hubOf(dir);
  if (hub) {
    // A row settled otherwise since it was read keeps its state: pending settles any way,
    // opened only as failed (the watch), and a settled one again only as itself (a note).
    const next = changeRow(hub, dir, id, (current) => {
      if (
        current.state !== "pending" &&
        current.state !== state &&
        !(current.state === "opened" && state === "failed")
      )
        throw new RequestError(`request ${id} is already ${current.state}`);
      return settled(current);
    });
    pruneHub(hub, dir, now);
    return next as SessionRequest;
  }
  const file = join(dir, `${id}.json`);
  const next = settled(JSON.parse(readFileSync(file, "utf8")));
  writeRequest(dir, file, next);
  prune(dir, now);
  return next;
}

/**
 * Withdraws a pending request (RISA-3766): settles it cancelled with WHY, so the
 * dispatcher never opens it and it prunes a day later like any settled one. Refuses
 * a missing request, a settled one, and one the dispatcher has stamped (openingAt):
 * it is being opened, so its session is stopped instead.
 */
export function cancelRequest(
  dir: string,
  id: string,
  why: string = "withdrawn by the requester",
  now: number = Date.now(),
) {
  const hub = hubOf(dir);
  if (hub) {
    const next = changeRow(
      hub,
      dir,
      id,
      (current) => {
        if (current.state !== "pending")
          throw new RequestError(`request ${id} is already ${current.state}; nothing to cancel`);
        if (current.openingAt)
          throw new RequestError(
            `request ${id} is being opened (since ${current.openingAt}); it can't be withdrawn now: stop its session, ${current.session}, instead`,
          );
        return { ...current, state: "cancelled", why, doneAt: new Date(now).toISOString() };
      },
      { own: false },
    );
    pruneHub(hub, dir, now);
    return next as SessionRequest;
  }
  let r: SessionRequest;
  try {
    r = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new RequestError(`no request ${id}`);
    throw e;
  }
  // Re-read under the lock: the dispatcher's stamp takes the same one (RISA-3790).
  return withRequestLock(dir, id, () => {
    r = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
    if (r.state !== "pending")
      throw new RequestError(`request ${id} is already ${r.state}; nothing to cancel`);
    if (r.openingAt)
      throw new RequestError(
        `request ${id} is being opened (since ${r.openingAt}); it can't be withdrawn now: stop its session, ${r.session}, instead`,
      );
    return settleRequest(dir, id, { state: "cancelled", why, now });
  });
}

/** Adds FIELDS to a request's file, atomically, leaving its state alone. */
export function markRequest(dir: string, id: string, fields: { tellFailed?: string; liveToldAt?: string }) {
  const hub = hubOf(dir);
  if (hub) return changeRow(hub, dir, id, (current) => ({ ...current, ...fields })) as SessionRequest;
  const file = join(dir, `${id}.json`);
  const next = { ...JSON.parse(readFileSync(file, "utf8")), ...fields };
  writeRequest(dir, file, next);
  return next;
}

/** Whether a request's outcomes go to the coordinator's mailbox too: it filed it. */
export const fromCoordinator = (r: SessionRequest) => r.from === COORDINATOR;

/** The command that files R again. */
export const retryCommand = (r: SessionRequest) =>
  `${toolCmd.prd} session request ${r.role ?? "backlog"} ${r.name}${r.brief ? " --brief <file>" : ""}${r.model !== (r.role === "task" ? DEFAULT_TASK_MODEL : DEFAULT_REQUEST_MODEL) ? ` --model ${r.model}` : ""}`;

/**
 * The coordinator's mailbox message on a request it filed: refused (the opener or the
 * decision said no), failed (opened, never started) or up (refused, then seen live).
 * Names the id, the session, why and what clears it.
 */
export function coordinatorText(
  r: SessionRequest,
  { outcome, why }: { outcome: "refused" | "failed" | "up"; why?: string },
) {
  if (outcome === "up")
    return `Session request ${r.id} came up after all: ${r.session} is live; don't open it again.`;
  const what = outcome === "failed" ? "was opened but never started" : "was not opened";
  return [
    `Session request ${r.id}: ${r.session} ${what}.`,
    `Why: ${oneLine(why ?? "no reason given")}`,
    `Clears: once that is fixed, retry with \`${retryCommand(r)}\`; check \`${toolCmd.prd} session requests\` and \`${toolCmd.prd} status\` first, as a refused start can still come up (you're told if it does).`,
  ].join("\n");
}

/**
 * The session name behind a claude process's backlog Remote Control name, or
 * null. A captain's name (captain.ts) is the main session's: `backlog`.
 */
export function backlogRemoteOf(args: string, claude: string = CLAUDE) {
  if (!runs(args, claude)) return null;
  if (
    CAPTAINS.some((c) =>
      new RegExp(`(?:^|\\s)--remote-control[ =](?:${MACHINE_TAG})?${c}(?=\\s|$)`).test(args),
    )
  )
    return CAPTAIN_SESSION;
  const m = new RegExp(
    `(?:^|\\s)--remote-control[ =](?:${PERSONA_TAG})?(?:${MACHINE_TAG})?backlog(?:( - |-)([a-z0-9]+(?:-[a-z0-9]+)*))?(?=\\s|$)`,
  ).exec(args);
  if (!m) return null;
  return m[2] ? sessionNameOf(m[2]) : "backlog";
}

/** The backlog names a live record or a running process holds: sessions up now, not just starting or rotating. */
function upBacklog(sessions: RequestSession[], processes: string[], claude: string) {
  const up = new Set(sessions.filter((s) => s.kind === "backlog" && s.live).map((s) => s.name));
  for (const args of processes) {
    const name = backlogRemoteOf(args, claude);
    if (name) up.add(name);
  }
  return up;
}

/** How many sessions hold each backlog name: a name's records and its processes are the same sessions. */
function liveBacklog({
  sessions,
  processes,
  starting,
  now,
  claude,
}: {
  sessions: RequestSession[];
  processes: string[];
  starting: string[];
  now: number;
  claude: string;
}) {
  const held: Map<string, number> = new Map();
  for (const s of sessions) {
    if (s.kind !== "backlog") continue;
    const at = typeof s.rotatingAt === "string" ? Date.parse(s.rotatingAt) : s.rotatingAt;
    const rotating =
      s.rotating && (typeof at !== "number" || Number.isNaN(at) || now - at < ROTATING_GRACE_MS);
    if (s.live || rotating) held.set(s.name, 1);
  }
  const running: Map<string, number> = new Map();
  for (const args of processes) {
    const name = backlogRemoteOf(args, claude);
    if (name) running.set(name, (running.get(name) ?? 0) + 1);
  }
  for (const [name, n] of running) held.set(name, Math.max(held.get(name) ?? 0, n));
  for (const name of starting) held.set(name, Math.max(held.get(name) ?? 0, 1));
  return held;
}

/**
 * What this tick does with the oldest pending request. A request whose session is up
 * already (a live record or a running process of its name) is served, never refused:
 * that session is the one it asked for (RISA-4453); one only starting or rotating is refused.
 * @param facts starting: backlog sessions opened moments ago that aren't up yet; work: the repo's work switch
 */
export function requestDecision({
  requests = [],
  sessions = [],
  processes = null,
  starting = [],
  max = DEFAULT_MAX_BACKLOG_SESSIONS,
  now,
  claude = CLAUDE,
  work = null,
}: {
  requests?: SessionRequest[];
  sessions?: RequestSession[];
  processes?: string[] | null;
  starting?: string[];
  max?: number;
  now: number;
  claude?: string;
  work?: { on: boolean; why: string } | null;
}):
  | { action: "none"; why: string }
  | { action: "open"; request: SessionRequest; why: string }
  | { action: "refuse"; request: SessionRequest; why: string }
  | { action: "serve"; request: SessionRequest; why: string } {
  const pending = requests.filter((r) => r.state === "pending");
  if (!pending.length) return { action: "none", why: "no pending request" };
  const workOff = workOffWhy(work);
  if (workOff) return { action: "refuse", request: pending[0], why: workOff };
  if (processes === null) return { action: "none", why: "the process list can't be read" };
  const request = pending[0];
  // A request opened moments ago holds its name until its session is up.
  const opened = requests
    .filter((r) => r.state === "opened" && now - Date.parse(r.doneAt ?? "") < START_GRACE_MS)
    .map((r) => r.session);
  const held = liveBacklog({ sessions, processes, starting: [...starting, ...opened], now, claude });
  if (upBacklog(sessions, processes, claude).has(request.session))
    return { action: "serve", request, why: `served by the live \`${request.remote}\`` };
  if (held.has(request.session))
    return { action: "refuse", request, why: `\`${request.remote}\` is already live` };
  const count = [...held.values()].reduce((a, b) => a + b, 0);
  if (count >= max)
    return { action: "refuse", request, why: `${count} backlog sessions are live, the limit is ${max}` };
  return { action: "open", request, why: `${count} of ${max} backlog sessions live` };
}

/**
 * The background launch (session.sh --headless) for an accepted request. A brief that went bad costs the
 * brief, never the session; a task's has no fallback (its brief is its steps),
 * so a bad one fails the prompt, never opening a task without them.
 */
export function requestLine({
  request: r,
  main,
  wrapper,
  sh,
}: {
  request: SessionRequest;
  main: string;
  wrapper: string;
  sh: (s: string) => string;
}) {
  // The prompt script in the wrapper's loops folder: the tool's own, which the project doesn't have.
  const script = sh(join(scriptLoops(wrapper), "prompt.sh"));
  const plain = r.role ? `${script} ${r.role} ${sh(r.name)}` : `${script} backlog`;
  const briefed = r.brief ? `${plain} --brief ${sh(r.brief)}` : plain;
  const prompt = r.brief && r.role !== "task" ? `${briefed} || ${plain}` : briefed;
  const role = r.role ? ` --role ${r.role}` : "";
  // The prompt is rendered in a checked assignment first: as an argument, a failing
  // "$(…)" doesn't stop the wrapper, so a task with a bad brief would open with none.
  // The line execs the wrapper itself, which exits once the background session is listed.
  return `cd ${sh(main)} && prompt="$(${prompt})" && exec ${sh(wrapper)} ${r.session} --kind backlog${role} --managed --headless -- --model ${sh(r.model)} --remote-control ${sh(r.remote)} "$prompt"`;
}

/** `s` in at most `n` characters, its end cut to an ellipsis. */
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`);

/**
 * The notice for the requester: one line within the board's MAX_TEXT. The id
 * and the outcome always stay; past the bound the variable parts (the
 * requester, the remote name, why) are cut, the longest first, to an ellipsis.
 */
export function requestNotice(
  r: SessionRequest,
  { opened, failed = false, why }: { opened: boolean; failed?: boolean; why?: string },
) {
  const parts: string[] = (opened ? [r.from, r.remote] : [r.from, r.remote, why]).map((p) => oneLine(p));
  const text = ([from, remote, reason]: string[]) => {
    const to = from ? ` (for ${from})` : "";
    return opened
      ? `request ${r.id}${to}: opened \`${remote}\``
      : `request ${r.id}${to}: \`${remote}\` ${failed ? "not started" : "not opened"}: ${reason}`;
  };
  const full = text(parts);
  if (full.length <= MAX_TEXT) return full;
  // The widest cap on each part that fits: the room left over the fixed text.
  const room = MAX_TEXT - (full.length - parts.reduce((n, p) => n + p.length, 0));
  let cap = Math.max(...parts.map((p) => p.length));
  while (cap > 1 && parts.reduce((n, p) => n + Math.min(p.length, cap), 0) > room) cap--;
  return text(parts.map((p) => clip(p, cap)));
}

/** `status`'s part: the pending requests under a heading, or "" (a line saying why when the hub can't answer; THROWDOWN throws instead when it is down). */
export function pendingPart(dir: string, { throwDown = false }: { throwDown?: boolean } = {}) {
  let all: SessionRequest[];
  try {
    all = readAllRequests(dir);
  } catch (e) {
    // A hub that can't answer is said, never shown as no requests.
    if (!(e instanceof RequestsDown) || (throwDown && (e.cause as Error | undefined)?.name === "HubDown"))
      throw e;
    return `SESSION REQUESTS: can't be read: ${oneLine(e.message)}\n`;
  }
  const pending = all.filter((r) => r.state === "pending");
  if (!pending.length) return "";
  return [
    `SESSION REQUESTS: ${pending.length} pending (${toolCmd.prd} session requests)`,
    ...pending.map((r) => `${r.id}  ${r.remote}  from ${r.from ?? "-"}${onMachine(r)}, ${r.requestedAt}`),
    "",
  ].join("\n");
}

/** Where a hub request was filed, for the lists: every machine's show. */
const onMachine = (r: SessionRequest) => (r.machine ? ` on ${r.machine}` : "");

const listLine = (r: SessionRequest) =>
  `${r.id}  ${r.state}  ${r.remote}  from ${r.from ?? "-"}${onMachine(r)}, ${r.requestedAt}${r.why ? `: ${r.why}` : ""}` +
  (r.noticeFailed ? ` (its notice failed: ${r.noticeFailed})` : "") +
  (r.tellFailed ? ` (its coordinator message failed: ${r.tellFailed})` : "");

/** A stamp's whole second: session records stamp theirs to the second. */
const secondOf = (at: string | undefined) => Math.floor(Date.parse(at ?? "") / 1000);

/** How long a session's record must live to confirm its start (or end with exit 0 sooner). */
export const CONFIRM_LIVED_MS = 60_000;
/** Past this from openingAt a no-record miss is never reopened: the watch ran late. */
export const WATCH_LATE_MS = 15 * 60_000;

export type WatchRecord = { name: string; record: SessionRecord; live: boolean };
/** A start claim as written (sessions.ts readPending), live while its wrapper is. */
export type WatchClaim = { name: string; pid: number; started: string; live: boolean };
export type WatchDecision = {
  action: "confirm" | "wait" | "retry" | "fail";
  request: SessionRequest;
  why: string;
};

/**
 * The start watch, pure: per opened request with openingAt and no confirmedAt (a
 * file without openingAt is never watched), what this tick does with it. Only
 * its session's record started at or after openingAt counts, cut to the second
 * as records stamp `started`. confirm: the record lived CONFIRM_LIVED_MS (live,
 * or ended that long after its start whatever its exit), or ended with exit 0;
 * wait: a live record younger than that, a claim held by a live wrapper younger
 * than START_CONFIRM_MS, or nothing yet inside START_CONFIRM_MS of openingAt; a
 * miss (a record that ended non-zero sooner, or nothing past START_CONFIRM_MS
 * and within WATCH_LATE_MS) is a retry, or a fail once retried. fail without a
 * retry: nothing past WATCH_LATE_MS (the watch ran late), a claim whose wrapper
 * died with no record, or one held past START_CONFIRM_MS from the claim (its
 * wrapper is left running).
 */
export function watchDecision({
  requests = [],
  sessions = [],
  claims = [],
  now,
}: {
  requests?: SessionRequest[];
  sessions?: WatchRecord[];
  claims?: WatchClaim[];
  now: number;
}): WatchDecision[] {
  const out: WatchDecision[] = [];
  for (const request of requests) {
    if (request.state !== "opened" || !request.openingAt || request.confirmedAt) continue;
    const since = secondOf(request.openingAt);
    if (Number.isNaN(since)) continue;
    const at = since * 1000;
    const miss = (why: string) =>
      out.push(
        request.retried
          ? { action: "fail", request, why: `no session confirmed within 3 minutes, twice: ${why}` }
          : { action: "retry", request, why },
      );
    const s = sessions.find((x) => x.name === request.session && secondOf(x.record.started) >= since);
    if (s) {
      const started = secondOf(s.record.started) * 1000;
      if (s.live) {
        if (now - started >= CONFIRM_LIVED_MS)
          out.push({ action: "confirm", request, why: "live 60 seconds" });
        else out.push({ action: "wait", request, why: "live, not yet 60 seconds" });
        continue;
      }
      const ended = s.record.ended ? secondOf(s.record.ended) * 1000 : NaN;
      if (ended - started >= CONFIRM_LIVED_MS)
        out.push({
          action: "confirm",
          request,
          why: `lived ${Math.round((ended - started) / 1000)} seconds`,
        });
      else if (s.record.ended && s.record.exit === 0)
        out.push({ action: "confirm", request, why: "ended with exit 0" });
      else miss(`${request.session} ended with exit ${s.record.exit ?? "unknown"}`);
      continue;
    }
    // Its session live on a record whose pid started before the open (a `claude --bg`
    // session's pid can predate its launch, RISA-4453): up all the same, timed from the open.
    if (sessions.some((x) => x.name === request.session && x.live)) {
      if (now - at >= CONFIRM_LIVED_MS) out.push({ action: "confirm", request, why: "live 60 seconds" });
      else out.push({ action: "wait", request, why: "live, not yet 60 seconds" });
      continue;
    }
    const c = claims.find((x) => x.name === request.session && secondOf(x.started) >= since);
    if (c?.live) {
      if (now - secondOf(c.started) * 1000 > START_CONFIRM_MS)
        out.push({ action: "fail", request, why: `still starting 3 minutes after its claim (pid ${c.pid})` });
      else out.push({ action: "wait", request, why: `its wrapper (pid ${c.pid}) is starting it` });
      continue;
    }
    if (c) {
      out.push({
        action: "fail",
        request,
        why: `its start claim's wrapper (pid ${c.pid}) died with no record`,
      });
      continue;
    }
    if (now - at > WATCH_LATE_MS)
      out.push({ action: "fail", request, why: "no record found; the watch ran late" });
    else if (now - at > START_CONFIRM_MS) miss("no session confirmed within 3 minutes");
    else out.push({ action: "wait", request, why: "no record yet" });
  }
  return out;
}

/**
 * Writes the watch's decisions, each only while its file still reads as decided
 * on (opened, unconfirmed, the same openingAt to the second): confirm stamps
 * confirmedAt; retry puts it back to pending with retried 1 and no openingAt (the
 * request step reopens it); fail settles it failed with why. A wait writes nothing. Returns
 * the decisions written.
 */
export function applyWatch(dir: string, decisions: WatchDecision[], now: number = Date.now()) {
  const hub = hubOf(dir);
  if (hub) return applyWatchHub(hub, dir, decisions, now);
  const done: WatchDecision[] = [];
  for (const d of decisions) {
    if (d.action === "wait") continue;
    const file = join(dir, `${d.request.id}.json`);
    let current: SessionRequest;
    try {
      current = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      // A request gone since the watch read it is a lost race; any other unreadable one is skipped.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(
          `session-requests: request ${d.request.id} didn't re-read: ${e instanceof Error ? e.message : String(e)}`,
        );
      continue;
    }
    if (
      current.state !== "opened" ||
      current.confirmedAt ||
      secondOf(current.openingAt) !== secondOf(d.request.openingAt)
    )
      continue;
    if (d.action === "confirm")
      writeRequest(dir, file, { ...current, confirmedAt: new Date(now).toISOString() });
    else if (d.action === "retry") {
      // Its old stamp goes too: pending again, the reopen stamps it afresh (RISA-3790).
      const { doneAt: _done, why: _why, openingAt: _opening, ...rest } = current;
      writeRequest(dir, file, { ...rest, state: "pending", retried: 1 });
    } else settleRequest(dir, d.request.id, { state: "failed", why: d.why, now });
    done.push(d);
  }
  return done;
}

/** applyWatch on the hub: each decision one change of this machine's row, read as decided on. */
function applyWatchHub(hub: Hub, dir: string, decisions: WatchDecision[], now: number) {
  const done: WatchDecision[] = [];
  let failed = false;
  for (const d of decisions) {
    if (d.action === "wait") continue;
    let changed: SessionRequest | null;
    try {
      changed = changeRow(hub, dir, d.request.id, (current) => {
        if (
          current.state !== "opened" ||
          current.confirmedAt ||
          secondOf(current.openingAt) !== secondOf(d.request.openingAt)
        )
          return null;
        if (d.action === "confirm") return { ...current, confirmedAt: new Date(now).toISOString() };
        if (d.action === "retry") {
          const { doneAt: _done, why: _why, openingAt: _opening, ...rest } = current;
          return { ...rest, state: "pending", retried: 1 };
        }
        failed = true;
        return { ...current, state: "failed", why: d.why, doneAt: new Date(now).toISOString() };
      });
    } catch (e) {
      // A row gone, or another machine's (never this watch's to settle), is left as it is.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    if (changed) done.push(d);
  }
  if (failed) pruneHub(hub, dir, now);
  return done;
}

/**
 * What `session wait` says of a request now, or null while it waits (pending, a
 * retry, or opened and not yet confirmed); refused, failed or cancelled ends it (1). A stamped request (openingAt) is
 * confirmed only by the start watch's confirmedAt. An older file is not watched:
 * its session's record started at or after its doneAt and live, or ended with
 * exit 0, confirms it; such a record that ended otherwise fails it.
 * @param record the session's record
 * @param live whether that record is live (sessions.ts recordLive)
 */
export function waitOutcome(
  r: SessionRequest,
  record: SessionRecord | null,
  live: boolean,
): { code: 0 | 1; line: string } | null {
  if (r.state === "refused" || r.state === "failed" || r.state === "cancelled")
    return { code: 1, line: `${r.state}: ${r.why ?? "no reason given"}` };
  if (r.state !== "opened") return null;
  if (r.confirmedAt) return { code: 0, line: "confirmed" };
  if (r.openingAt) return null;
  const since = secondOf(r.doneAt);
  if (!record || Number.isNaN(since) || !(secondOf(record.started) >= since)) return null;
  if (live || (record.ended && record.exit === 0)) return { code: 0, line: "confirmed" };
  // Its session ended with a failure: nothing more will start for this open.
  if (record.ended)
    return { code: 1, line: `failed: ${r.session} ended with exit ${record.exit ?? "unknown"}` };
  return null;
}

/**
 * Whether E, or an error it wraps (RequestsDown's cause), is a lost or refused hub connection:
 * the hub client's HubDown naming a connect timeout, a refused or reset connect or a dropped
 * connection (hub-retry.ts connectFailure; the client wraps the driver's lost connection so).
 * A query error is not.
 */
export function droppedHub(e: unknown) {
  for (let x: any = e, depth = 0; x && depth < 5; x = x.cause, depth++) if (connectFailure(x)) return true;
  return false;
}

/** What `session wait`'s loop reads each poll: the request, its session's record and liveness. */
export type WaitRead = () => { request: SessionRequest | null; record: SessionRecord | null; live: boolean };

/**
 * `session wait`'s loop: READ each POLL ms until waitOutcome says, or END (ms since the epoch,
 * Infinity for none) passes ({ code: 2, line: "waiting" }). A read that fails to reach the hub
 * (droppedHub) is tried again on the same cadence, one LOG line per outage, until END
 * (RISA-4282); any other error ends the wait at once, thrown.
 */
export async function waitLoop(
  read: WaitRead,
  id: string,
  {
    end,
    poll = WAIT_POLL_MS,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms)),
    log = (line: string) => console.error(line),
  }: {
    end: number;
    poll?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    log?: (line: string) => void;
  },
): Promise<{ code: 0 | 1 | 2; line: string }> {
  let down = false;
  for (;;) {
    let got: ReturnType<WaitRead> | null = null;
    try {
      got = read();
    } catch (e) {
      if (!droppedHub(e)) throw e;
      if (!down)
        log(
          `session wait: the hub dropped the connection, retrying until the deadline (${oneLine(e instanceof Error ? e.message : String(e))})`,
        );
      down = true;
    }
    if (got) {
      down = false;
      if (!got.request) throw new RequestError(`no request ${id}`);
      const outcome = waitOutcome(got.request, got.record, got.live);
      if (outcome) return outcome;
    }
    if (now() >= end) return { code: 2, line: "waiting" };
    await sleep(Math.min(poll, Math.max(0, end - now())));
  }
}

/** `session wait <rN> [--timeout s]`: polls until waitOutcome says, or the timeout (exit 2, `waiting`). */
async function waitFor(dir: string, args: string[]) {
  const usage = `usage: ${toolCmd.prd} session wait <rN> [--timeout s]`;
  const [id, ...opts] = args;
  if (!id || !/^r\d+$/.test(id)) throw new RequestError(usage);
  let timeout = Infinity;
  if (opts.length) {
    if (opts.length !== 2 || opts[0] !== "--timeout" || !/^\d+$/.test(opts[1])) throw new RequestError(usage);
    timeout = Number(opts[1]) * 1000;
  }
  const sessionsDir = process.env.RISA_SESSIONS_DIR;
  if (!sessionsDir) throw new RequestError(`RISA_SESSIONS_DIR isn't set (run this through ${toolCmd.prd})`);
  const outcome = await waitLoop(
    () => {
      const request = readRequest(dir, id);
      const record =
        request && request.state === "opened" && !request.openingAt
          ? readRecord(sessionsDir, request.session)
          : null;
      return { request, record, live: Boolean(record?.pid && recordLive(record)) };
    },
    id,
    { end: Date.now() + timeout },
  );
  console.log(outcome.line);
  return outcome.code;
}

/** The live session record of the calling shell's ancestor claude, by name, or null. */
function callerName(sessionsDir: string | undefined) {
  if (!sessionsDir) return null;
  try {
    const table = processTable();
    const pid = ancestorClaude(process.pid, table, claudeName(), { background: true });
    if (!pid) return null;
    return recordOfClaude(pid, readRecords(sessionsDir), { args: table.get(pid)?.args ?? "" })?.name ?? null;
  } catch {
    // fallback: no live holder found (no Claude ancestor, no records) is the usual answer
    return null;
  }
}

async function cli(argv: string[]) {
  const dir = process.env.RISA_REQUESTS_DIR;
  if (!dir) throw new RequestError(`RISA_REQUESTS_DIR isn't set (run this through ${toolCmd.prd})`);
  const [cmd, ...rest] = argv;
  if (cmd === "start") {
    if (rest.length) throw new RequestError(`usage: ${toolCmd.prd} session start`);
    process.exitCode = await sessionStart();
    return;
  }
  if (cmd === "wait") {
    process.exitCode = await waitFor(dir, rest);
    return;
  }
  if (cmd === "cancel") {
    const [id, ...opts] = rest;
    const usage = `usage: ${toolCmd.prd} session cancel <rN> [--why <text>]`;
    if (!id || !/^r\d+$/.test(id)) throw new RequestError(usage);
    if (opts.length && (opts.length !== 2 || opts[0] !== "--why" || !opts[1].trim()))
      throw new RequestError(usage);
    cancelRequest(dir, id, opts.length ? oneLine(opts[1]) : undefined);
    console.log(`${id} cancelled`);
    return;
  }
  if (cmd === "requests") {
    if (rest.length > 1 || (rest[0] && rest[0] !== "--json")) throw new RequestError(USAGE);
    const all = readAllRequests(dir);
    const now = Date.now();
    const shown = all.filter(
      (r) => r.state === "pending" || now - Date.parse(r.doneAt ?? "") <= KEEP_SETTLED_MS,
    );
    if (rest[0]) console.log(JSON.stringify(shown));
    else console.log(shown.length ? shown.map(listLine).join("\n") : "No session requests.");
    return;
  }
  if (cmd !== "request") throw new RequestError(USAGE);
  const [kind, name, ...opts] = rest;
  if (kind !== "backlog" && !ROLES.includes(kind as any))
    throw new RequestError(`only backlog, researcher and task sessions can be requested. ${USAGE}`);
  if (!name || name.startsWith("-")) throw new RequestError(USAGE);
  let brief = null;
  let model = null;
  for (let i = 0; i < opts.length; i++) {
    const value = opts[i + 1];
    if ((opts[i] !== "--brief" && opts[i] !== "--model") || !value) throw new RequestError(USAGE);
    if (opts[i] === "--brief") brief = value;
    else model = value;
    i++;
  }
  if (!validName(name))
    throw new RequestError(`a session name is lowercase words and dashes, ${MAX_NAME} characters at most`);
  if (brief) {
    const { briefProblem } = await import("./rotate.ts");
    const why = briefProblem(brief);
    if (why) throw new RequestError(why);
  }
  const role = kind === "backlog" ? null : kind;
  if (role === "task" && !brief) throw new RequestError("a task request needs its steps: --brief <file>");
  const filed = fileRequest(
    dir,
    { name, role, brief, model, from: callerName(process.env.RISA_SESSIONS_DIR) },
    role === "task" ? await configPlanReader() : undefined,
  );
  if ("held" in filed) {
    console.log(filed.held);
    return;
  }
  const r = filed.request;
  console.log(r.id);
  console.error(
    `Requested \`${r.remote}\`: the dispatcher's next tick opens it and posts the outcome (${toolCmd.prd} notices).`,
  );
}

if (isMain(import.meta.url)) {
  cli(process.argv.slice(2)).catch((e) => {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof RequestError ? 2 : 1);
  });
}
