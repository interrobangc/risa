// A session's context size: each kind's limits, the size records and what a status line says of one.
//
// Each kind has a soft, an urgent and a hard limit (limitsFor: 120k/175k/225k for an
// orchestrator, 160k/200k/250k for a planner, 90k/125k and no hard for a backlog or inbox
// session, a planner's for a lead, 60k soft and 90k hard for the tender, 250k/325k and no hard for the coordinator, 175k
// soft and 300k hard for a side agent, which a subagent is held to as well). A builder's session (a
// `prd` one whose record has `builder`; RISA-4686) has none: its size is recorded only.
//
// Records, in .context beside the sessions folder (the main checkout's .loops):
//   <name>.json            pid, size, readAt, firstOverAt (past soft), remindedAt,
//                          remindedSize (where the next soft reminder counts
//                          from), urgentOverAt (past urgent), hardOverAt (past
//                          hard), nudgeAt (a nudge is waiting), nudgeDeliveredAt,
//                          keep { reason, until }, swapToldAt (the swap whose
//                          hand-off line it was given); a builder's has compactions and
//                          conversation (its Claude session id) and none of the limit fields.
//                          One whose pid isn't the live session's is stale and
//                          ignored.
//   .agents/<name>/<id>.json   the same for one subagent of that session, with
//                          remindedSize (where its next soft reminder counts from)
//   <name>.codex-size.json     a Codex session's live size, its driver's (writeCodexSize)
//
// A project sets any of the three per role in risa.json (roles.<role>.context.{soft,urgent,hard}:
// orchestrator, planner, backlog, inbox, tender, coordinator). Env is the last word, for every kind: RISA_CONTEXT_LIMIT
// (soft), RISA_CONTEXT_URGENT_LIMIT (urgent, kept between soft and hard), RISA_CONTEXT_HARD_LIMIT
// (hard, never below soft) and RISA_CONTEXT_REMIND_MIN (10) are for orchestrators, planners,
// backlog, inbox, tender and coordinator sessions; a subagent's limits are constants.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config/config.ts";
import { adapterFor, can, unknownProgram } from "../providers/door.ts";
import { describe, isRole } from "../roles/door.ts";
import { readRecordFile } from "../shared/update-record.ts";
import { listingOf, machineFlavor } from "./captain.ts";
import type { Listing } from "./captain.ts";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";
import { LEAD_ROLE, isLead } from "./lead-name.ts";
import { liveModel } from "./live-model.ts";
import { passProbe, recordLive } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import { sessionLabel } from "./session-names.ts";

const MIN_MS = 60_000;
// A subagent is held to a side agent's limits.
const SIDE_LIMITS = describe("side", { when: "open" }).limits;
export const LOOP_SOFT = SIDE_LIMITS.soft;
export const LOOP_HARD = SIDE_LIMITS.urgent;

const positive = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? n : fallback;
};
/** The project's config, or null when it doesn't load: the hook never fails on it. */
export const configOrNull = (env: NodeJS.ProcessEnv) => {
  try {
    return loadConfig({ env }).config;
  } catch {
    // fallback: a config that doesn't load leaves the default limits; other commands report it
    return null;
  }
};
/**
 * A session kind's limits: agent roles' (describe), then the project's `roles.<role>.context`, then
 * the env variables (above) for every kind. Hard never below soft; urgent between the two.
 * `config` unset: the project's, read now (null: none).
 */
export function limitsFor(
  kind: string | undefined,
  { env = process.env, config }: { env?: NodeJS.ProcessEnv; config?: Record<string, any> | null } = {},
): { soft: number; urgent: number; hard: number | null } {
  const { as, limits: base, limitsSet } = describe(isRole(kind) ? kind : "unknown", { when: "open" });
  const set = limitsSet
    ? ((config === undefined ? configOrNull(env) : config)?.roles?.[as.project]?.context ?? {})
    : {};
  const pick = (k: "soft" | "urgent" | "hard", name: string) =>
    positive(env[name], Number.isInteger(set[k]) && set[k] > 0 ? set[k] : (base[k] ?? 0));
  const soft = pick("soft", "RISA_CONTEXT_LIMIT");
  const hard = base.hard === null ? null : Math.max(pick("hard", "RISA_CONTEXT_HARD_LIMIT"), soft);
  const urgent = Math.min(Math.max(pick("urgent", "RISA_CONTEXT_URGENT_LIMIT"), soft), hard ?? Infinity);
  return { soft, urgent, hard };
}
/** The limits of the session of RECORD: its kind's (limitsFor), but a lead's its role's own, as its kind is the backlog's. */
export const limitsOfRecord = (
  record: { kind?: string; role?: string | null },
  opts: Parameters<typeof limitsFor>[1] = {},
) => limitsFor(isLead(record) ? LEAD_ROLE : record.kind, opts);
/** The kinds that rotate at no size: the watch records theirs and tells them nothing of it (RISA-6061). */
const SIZE_ONLY: readonly unknown[] = ["hotfix", "recovery"];
export const sizeOnly = (record: { kind?: string }) => SIZE_ONLY.includes(record.kind);

/**
 * RECORD's limits as limitsOfRecord gives them, or none at all (both null) for a builder's
 * session (`builder`, builder-topic.ts) and a kind that rotates at no size (sizeOnly): its size is
 * recorded and shown, never held to a limit.
 */
export function recordLimits(
  record: { kind?: string; role?: string | null; builder?: unknown },
  opts: Parameters<typeof limitsFor>[1] = {},
): { soft: number | null; hard: number | null } {
  if (record.builder === true || sizeOnly(record)) return { soft: null, hard: null };
  const { soft, hard } = limitsOfRecord(record, opts);
  return { soft, hard };
}
export const remindMsOf = (env = process.env) => positive(env.RISA_CONTEXT_REMIND_MIN, 10) * MIN_MS;
export const keepMsOf = (env = process.env) => positive(env.RISA_CONTEXT_KEEP_MIN, 30) * MIN_MS;

export const contextDirOf = (sessionsDir: string) => join(dirname(sessionsDir), ".context");
export const kilo = (n: number) => `${Math.round(n / 1000)}k`;

/** Where Codex session NAME's live size is (writeCodexSize), beside its size record in DIR (contextDirOf). */
const codexSizeFile = (dir: string, name: string) => join(dir, `${name}.codex-size.json`);

/**
 * Store a Codex session's latest context size (its driver's, from app-server's token usage),
 * as the session PID's: the context hook reads it (codexSize) in place of a transcript.
 * SESSIONS is the session records' folder. Written whole, by rename. Throws on an unwritable folder.
 */
export function writeCodexSize(sessions: string, name: string, { pid, size }: { pid: number; size: number }) {
  const dir = contextDirOf(sessions);
  mkdirSync(dir, { recursive: true });
  const file = codexSizeFile(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ pid, size })}\n`);
  renameSync(tmp, file);
}

/** Codex session NAME's live size (writeCodexSize) while it is the session PID's, else null. */
export function codexSize(sessions: string, name: string, pid: number): number | null {
  const r = readRecordFile(codexSizeFile(contextDirOf(sessions), name));
  return r?.pid === pid && typeof r.size === "number" && Number.isFinite(r.size) ? r.size : null;
}

/**
 * A session's size for its hook: a Codex session's (any whose program takes a companion) is its driver's live
 * number (codexSize); any other's, TRANSCRIPT's as its program reads it, null when it has none.
 */
export function sessionSize(
  session: { cli?: unknown },
  {
    sessions,
    name,
    pid,
    transcript,
    agent = false,
  }: {
    sessions: string;
    name: string;
    pid: number;
    transcript: unknown;
    agent?: boolean;
  },
): number | null {
  if (can(session, "companion") && !agent) return codexSize(sessions, name, pid);
  const odd = unknownProgram(session);
  if (odd) console.error(`context: ${name}'s size is unknown: ${odd}`);
  return typeof transcript === "string" && !odd
    ? adapterFor(session).wrote.size(transcript, { agent })
    : null;
}

/** NAME's size record while it is the session PID's, else null (stale). */
export function sizeRecord(dir: string, name: string, pid: number) {
  const record = readRecordFile(join(dir, `${name}.json`));
  return record?.pid === pid ? record : null;
}

/** Whether size record CURRENT is of this conversation: its id when both are known, else its process. */
export const sameConversation = (
  current: any,
  pid: number,
  conversation: string | null | undefined,
): boolean =>
  conversation && current?.conversation ? current.conversation === conversation : current?.pid === pid;

/**
 * A live session's size for its status line: "over soft" past the soft limit, "OVER hard"
 * past the hard one. `hard` null: the session has none (a backlog or inbox session);
 * `limit` null too: a builder's (recordLimits).
 */
export function sizeNote(
  record: any,
  {
    limit = limitsFor(undefined).soft,
    hard = limitsFor(undefined).hard,
    now = Date.now(),
  }: { limit?: number | null; hard?: number | null; now?: number } = {},
): string {
  if (typeof record?.size !== "number") return "no size yet";
  const over =
    hard !== null && record.size > hard
      ? " OVER hard"
      : limit !== null && record.size > limit
        ? " over soft"
        : "";
  const kept = record.keep && Date.parse(record.keep.until) > now ? `, kept: ${record.keep.reason}` : "";
  return `${kilo(record.size)}${over}${kept}`;
}

/**
 * Every live session with its size and limits (`hard` null for a backlog or inbox session, both for a builder's) and its label under FLAVOR (`Captain Sisko`; null without
 * a persona, as every session under none). `limit` unset: each session's kind's own.
 * `userAt`: the `promptAt` of the session's own heartbeat record (an agent's never)
 * when its pid is the row's, else null. `liveModel`: the full id of the model it runs on now
 * (live-model.ts), or null; `model` is the record's, what it was started with.
 */
export function liveSizes(
  sessions: string,
  {
    limit: fixed,
    hardLimit,
    now = Date.now(),
    flavor = machineFlavor(),
    pass,
    listing,
  }: {
    limit?: number;
    hardLimit?: number;
    now?: number;
    flavor?: string;
    pass?: { records: { name: string; record: any }[]; stateOf: (record: any) => { state: string } };
    listing?: Listing;
  } = {},
) {
  const dir = contextDirOf(sessions);
  const { records, worn } = listing ?? (pass ? { records: pass.records } : listingOf(sessions, flavor));
  const probe = pass ? undefined : (worn?.probe() ?? passProbe(records, now));
  const live = records.filter(({ record }) =>
    pass ? pass.stateOf(record).state !== "dead" : recordLive(record, { now, probe }),
  );
  const names = new Set(live.map(({ name }) => name));
  const beats: Map<string, any> = new Map();
  for (const r of readHeartbeats(heartbeatDirOf(sessions), undefined, { sessions: (n) => names.has(n) }))
    if (!r.agent) beats.set(r.session, r);
  return live.map(({ name, record }) => {
    const size = sizeRecord(dir, name, record.pid ?? 0);
    const keep = size?.keep && Date.parse(size.keep.until) > now ? size.keep : null;
    const limits = recordLimits(record);
    const limit = limits.soft === null ? null : (fixed ?? limits.soft);
    const hard = limits.hard === null ? null : (hardLimit ?? limits.hard);
    const beat = beats.get(name);
    const own = beat && Number(beat.pid) === Number(record.pid) ? beat : null;
    const userAt = typeof own?.promptAt === "string" ? own.promptAt : null;
    return {
      name,
      pid: record.pid,
      model: record.model ?? null,
      liveModel: liveModel(sessions, name, record, own?.transcript),
      size: size?.size ?? null,
      limit,
      hard,
      over: limit !== null && (size?.size ?? 0) > limit,
      overHard: hard !== null && (size?.size ?? 0) > hard,
      readAt: size?.readAt ?? null,
      keep,
      note: sizeNote(size, { limit, hard, now }),
      label: sessionLabel({ ...record, name }, flavor, worn) || null,
      userAt,
    };
  });
}
