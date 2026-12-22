#!/usr/bin/env node
// The cost record (RISA-560): tokens by model for each PRD's planning, its
// orchestration and each slice, from Claude Code's transcripts and the ledger.
//
//   node loops/cost/cost.ts report [<topic>] [--json]   the table (no topic: one total line per topic)
//   node loops/cost/cost.ts report [<topic>] --ci       the CI turns' price, a line per topic
//     --since <date> --until <date> (UTC days, inclusive) or --day <date> keep the rows dated
//     in them (an undated row only counts with no range); --by-day prints a line per day
//     (the topic's, else every topic's), the undated last. The report reads the hub's cost
//     rows merged with the live transcripts (collect); no hub configured or a down hub is
//     an error, never a partial report. Its last line names each ledger file whose topic
//     has no hub rows yet (notImported).
//     --ceilings ends the report (not --items, nor another project's) with this checkout's
//     size and speed numbers (cost/ceilings.ts, RISA-2923): doc bytes, CI tier seconds and
//     prompt lengths against their ceilings, over or under, unknown with a reason (--json's
//     ceilings). Imported only then: it reads ci/, which a copy of loops/ lacks.
//   node loops/cost/cost.ts report ... --project <name> | --all   another project's rows, or each
//     project's with rows (costProjects) under a `== <project> ==` line (RISA-1895): hub rows
//     only for any project but this checkout's (`cost: <project>: hub rows only`), since the
//     live read maps folders by this checkout's config; --items refuses either but this
//     project's (its ids, registry and trunk are this checkout's), naming the checkout to run it in
//   node loops/cost/cost.ts report --items [--since <date>] [--until <date>] [--json]
//     weighted tokens per landed item, a line per day and kind (fix, design, feature,
//     hotfix, side, standing-session), the velocity review (items per working lane-hour,
//     cost/lane-hours.ts) and a total (cost/cost-items.ts): the same rows, the trunk's landings
//     and the registry's kinds; then a line per topic, its weighted spend beside its test
//     churn (cost/cost-churn.ts, from this machine's run log and check log: RISA_RUN_LOG,
//     RISA_CHECK_LOG, else <main>/.loops/), and --json's byTopic, keyed by topic
//     Every report form, after printing, writes `cost: unpriced model ids: …` to stderr and
//     exits 1 when its rows have a model id loops/cost/token-price.ts doesn't price (RISA-1899)
//   node loops/cost/cost.ts ledger <topic>              put the topic's transcript rows on the hub
//   node loops/cost/cost.ts ledger --standing           the standing sweep (cost/cost-standing.ts): the
//                                                   tagged backlog, inbox, coordinator, tender,
//                                                   hotfix, side and recovery transcripts changed
//                                                   since its last run; quiet
//                                                   with nothing to put or no hub configured;
//                                                   --backfill first tags the named backlog
//                                                   sessions' older transcripts (backfillNamed)
//   node loops/cost/cost.ts report import               put every ledger file's rows on the hub
//                                                   (importLedgers), the files left as they are
//
// A topic's transcripts are in the projects folders of its worktrees
// (<main>/.loops/<topic>, plan-<topic>, <topic>-<n>, in Claude Code's encoding:
// every character but a letter or digit as `-`), each session's .jsonl and the
// subagents/agent-*.jsonl beside it with its meta.json. A plan-<topic> folder is
// the planning only while no registry row or prd/plan-<topic> branch makes
// plan-<topic> a topic of its own (isTopic). One folder can hold two topics' sessions
// (.loops/forms-3 was forms' slice 3, then topic forms-3's own), so each session file is
// judged by its own branch, its subagents going with it (RISA-4712): transcriptRows gives the
// message ids it left out as another's, and collect drops a stored row of the topic with one
// of them, unless the topic's own logs have it; nothing stored is deleted.
// The projects folders are every Claude
// account's on the machine (claudeProjectDirs, RISA-1891): RISA_CLAUDE_PROJECTS alone when
// set, else the machine config's accounts', its repos' claudeConfigDir's and the current
// one's (host.ts's claudeProjects), each read once. The ledger keeps the rows (by message id: model, the
// four counts, the line) after the transcripts are gone: the hub's cost rows
// (cost/hub-cost.ts, written by `ledger`, which rm runs) under the project's name. The
// old ledger files, .loops/.cost/<topic>.json, are read only by `report import` (which
// puts them on the hub) and the report's not-imported line; nothing writes them any more.
// Each assistant message counts once, by its id, across every file and the ledger:
// the last line of a streamed message wins, a --continue copy adds nothing. A row
// keeps its message's time (`at`, ISO) and the 1-hour part of its cache write
// (`cacheWrite1h`, as cost/token-price.ts's tokensOf splits it), for the hub's cost rows.
// A message that ran a CI or sync command (CI_COMMAND) and the assistant message
// after it (reading the result) are the CI turns (`ci`, kept in the ledger); `runs`
// counts its `ci run` and `land` calls; --ci prices them per topic.
//
// Codex runs count too (codexRows): each Codex log under Codex's home (RISA_CODEX_HOME, else
// CODEX_HOME, else ~/.codex; providers/codex/log.ts reads them) whose working folder is one of the
// topic's worktrees gives a row per turn, keyed by the log's path and the turn's index, tied
// to planning, a slice, orchestration or the builder by that folder as a Claude folder's rows are.
//
// A builder topic's one session (RISA-4690) is told by how its first prompt opens
// (BUILDER_OPENING): its line is `builder`, with its subagents and the reviewers started after it
// in the topic's worktree (builderSessions).
//
// The pure parts (parseTranscript, attribute, mergeRows, summarise) take what the
// CLI read; the CLI only reads, and writes only the hub's cost rows. The hub is
// RISA_HUB_URL, else the machine config's hub.url (live-backend.ts hubEnv); with
// neither, no hub is configured (the git-only mode), which isn't a down hub.
// The main checkout is RISA_MAIN, else the first worktree of this repo.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { parseRegistry } from "../../backlog/registry.ts";
import { archiveText, backlogText } from "../../backlog/backlog-home.ts";
import { parse as parseBacklog } from "../../backlog/format.ts";
import { backlogIds, branchKinds, configIn, loadConfig, loadConfigOrExit } from "../config/config.ts";
import {
  costPerItem,
  formatItems,
  formatTopicChurn,
  itemTopics,
  landedByDay,
  topicChurn,
  topicKinds,
} from "./cost-items.ts";
import { churnByTopic } from "./cost-churn.ts";
import { runLogPath } from "../landing/run-log.ts";
import { laneHours } from "./lane-hours.ts";
import { claudeProjects, codexHome, projectFolder } from "../config/host.ts";
import { backfillNamed, sweepStanding } from "./cost-standing.ts";
import { costProjects, costRows, costTopics, putCostRows } from "./hub-cost.ts";
import { hubEnv } from "../store/live-backend.ts";
import { HUB_VAR, MachineConfigError, accountsOf, loadMachineConfig } from "../config/machine.ts";
import { tokensOf, unpricedModels } from "./token-price.ts";
import { codexLogs, parseCodexLog } from "../providers/door.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The four counts, in the order the table shows them. */
export const COUNTS = ["input", "output", "cacheRead", "cacheWrite"] as const;
const COUNT_NAMES = { input: "input", output: "output", cacheRead: "cache read", cacheWrite: "cache write" };

export type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Sizes = typeof import("./ceilings.ts");
export type Row = Counts & {
  id: string;
  model: string;
  file?: string;
  worktree?: string;
  subagent?: boolean | null;
  description?: string;
  prompt?: string;
  line?: string;
  ci?: boolean;
  runs?: number;
  cacheWrite1h?: number;
  at?: string | null;
  /** The session file it is from: its own, or its subagent's parent's. */
  session?: string;
};
/** A session in a topic's own worktree: its file, its first prompt and its first timestamp. */
export type Session = { session: string; prompt: string; start: string };
export type HubFn = (op: string, args?: any) => any;
export type Flags = ReturnType<typeof parseArgs>["flags"];
export type Summary = ReturnType<typeof summarise>;

/** How a builder's first prompt opens (prompts/builder.md), and an orchestrator's (prompts/orchestrator.md): what tells them apart. */
export const BUILDER_OPENING = 'You are the builder for "';
export const ORCHESTRATOR_OPENING = 'You are the PRD orchestrator for "';

/** Who a session's first PROMPT says it is: by a line opening so, as a hand-over brief can stand before it. */
function roleOf(prompt: string | undefined) {
  const lines = (prompt ?? "").split("\n");
  if (lines.some((l) => l.startsWith(BUILDER_OPENING))) return "builder";
  return lines.some((l) => l.startsWith(ORCHESTRATOR_OPENING)) ? "orchestrator" : null;
}

/** A CI or sync command in a Bash command: risa's (or prd.sh's) ci run, ci gate, ci status, sync or land. */
export const CI_COMMAND = /\b(?:risa|prd\.sh)\s+(?:ci\s+(?:run|gate|status)|sync|land)\b/;
/** A call that requests a CI run: ci run or land. */
const RUN_COMMAND = /\b(?:risa|prd\.sh)\s+(?:ci\s+run|land)\b/g;

/** A message's Bash tool_use blocks, as [block id, command]. */
const bashCalls = (content: unknown) =>
  Array.isArray(content)
    ? content
        .filter((b) => b?.type === "tool_use" && b.name === "Bash" && typeof b.input?.command === "string")
        .map((b, i): [string, string] => [String(b.id ?? i), b.input.command as string])
    : [];

const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);

/** The text of a user message's content: a string, or its text blocks joined. */
const textOf = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((b) => b?.type === "text" && typeof b.text === "string")
          .map((b) => b.text)
          .join("\n")
      : "";

/**
 * One transcript's TEXT (JSONL) as rows, one per assistant message id (the last
 * line of a message wins), each with FILE, WORKTREE (its worktree's name) and,
 * for a subagent (META, its meta.json), the meta's description. Also the first
 * user prompt (on each row too), the first git branch seen, the first timestamp (`start`, else
 * ""), and how many lines weren't JSON. Claude Code's own <synthetic> replies aren't billed and are left out.
 */
export function parseTranscript(
  text: string,
  {
    file = "",
    worktree = "",
    meta = null,
  }: { file?: string; worktree?: string; meta?: { description?: string } | null } = {},
) {
  const byId = new Map<string, Row>();
  let malformed = 0;
  let prompt = "";
  let branch = "";
  let start = "";
  /** By message id, its CI calls by tool_use id: the runs each requests. */
  const ciCalls = new Map<string, Map<string, number>>();
  const order: string[] = []; // message ids by first line
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      malformed++;
      return;
    }
    if (!entry || typeof entry !== "object") {
      malformed++;
      return;
    }
    if (!start && Number.isFinite(Date.parse(entry.timestamp)))
      start = new Date(entry.timestamp).toISOString();
    if (!branch && typeof entry.gitBranch === "string") branch = entry.gitBranch;
    if (!prompt && entry.type === "user") prompt = textOf(entry.message?.content);
    const msg = entry.message;
    if (entry.type !== "assistant" || !msg?.usage || typeof msg.model !== "string") return;
    if (msg.model.startsWith("<")) return;
    const id = String(msg.id ?? entry.requestId ?? `${file}:${i + 1}`);
    const u = msg.usage;
    const at = Date.parse(entry.timestamp);
    const cacheWrite1h = tokensOf(u).write1h;
    if (!byId.has(id)) order.push(id);
    for (const [callId, command] of bashCalls(msg.content)) {
      if (!CI_COMMAND.test(command)) continue;
      if (!ciCalls.has(id)) ciCalls.set(id, new Map());
      ciCalls.get(id)?.set(callId, command.match(RUN_COMMAND)?.length ?? 0);
    }
    byId.delete(id); // re-inserted: the order is each message's last line
    byId.set(id, {
      id,
      model: msg.model,
      input: num(u.input_tokens),
      output: num(u.output_tokens),
      cacheRead: num(u.cache_read_input_tokens),
      cacheWrite: num(u.cache_creation_input_tokens),
      ...(cacheWrite1h ? { cacheWrite1h } : {}),
      ...(Number.isFinite(at) ? { at: new Date(at).toISOString() } : {}),
      file,
      worktree,
      subagent: !!meta,
      ...(meta?.description ? { description: meta.description } : {}),
    });
  });
  // A CI message and the next one (reading the result) are CI turns.
  const ci = new Set(order.flatMap((id, i) => (ciCalls.has(id) ? [id, order[i + 1]] : [])));
  const rows = [...byId.values()].map((r) => {
    const runs = [...(ciCalls.get(r.id)?.values() ?? [])].reduce((a, b) => a + b, 0);
    return { ...r, prompt, ...(ci.has(r.id) ? { ci: true } : {}), ...(runs ? { runs } : {}) };
  });
  return { rows, malformed, prompt, branch, start };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Of SESSIONS, the files of those whose tokens are a builder's: its own sessions, and each other
 * one (its code reviewer's, a Codex run) whose latest builder or orchestrator started before it
 * was a builder.
 */
function builderSessions(sessions: Session[]) {
  const led = sessions
    .map((s) => ({ ...s, role: roleOf(s.prompt) }))
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const before = (s: Session) =>
    s.start ? led.filter((l) => l.role && l.start && l.start <= s.start).at(-1)?.role : null;
  return new Set(led.filter((s) => (s.role ?? before(s)) === "builder").map((s) => s.session));
}

/**
 * ROWS with the line of TOPIC each belongs to: a plan-<topic> worktree's are
 * "planning"; a builder's session's in TOPIC's own worktree "builder" (builderSessions of
 * SESSIONS, those of that worktree), its subagents' too whatever they were described as;
 * a subagent's go to the slice its description names (`slice 2`),
 * else the slice worktree its first prompt names (.loops/<topic>-<n>); a slice
 * worktree's own session to its slice; the rest are "orchestration". A row that
 * already has a line (the ledger's) keeps it. With PLANTOPIC (plan-<topic> is a
 * topic of its own: planTopic), a plan-<topic> worktree's rows are that topic's,
 * not this one's planning, and are left out. Each row out is the ledger's shape:
 * id, model, the four counts, line, subagent (true for a subagents/agent-*.jsonl
 * transcript's row, else false), and cacheWrite1h, ci, runs and at when set.
 */
export function attribute(
  rows: Row[],
  topic: string,
  { planTopic = false, sessions = [] }: { planTopic?: boolean; sessions?: Session[] } = {},
) {
  const built = builderSessions(sessions);
  if (planTopic) rows = rows.filter((r) => r.line || r.worktree !== `plan-${topic}`);
  const named = new RegExp(`\\.loops/${escape(topic)}-(\\d+)(?![\\w.-])`);
  const sliceDir = new RegExp(`^${escape(topic)}-(\\d+)$`);
  return rows.map((r) => {
    let line = r.line;
    if (!line) {
      const n =
        r.worktree === `plan-${topic}`
          ? null
          : r.subagent
            ? (/slice\s*(\d+)/i.exec(r.description ?? "")?.[1] ?? named.exec(r.prompt ?? "")?.[1])
            : sliceDir.exec(r.worktree ?? "")?.[1];
      line = r.worktree === `plan-${topic}` ? "planning" : n ? `slice ${Number(n)}` : "orchestration";
      if (r.worktree === topic && r.session && built.has(r.session)) line = "builder";
    }
    const { id, model, input, output, cacheRead, cacheWrite } = r;
    return {
      id,
      model,
      input,
      output,
      cacheRead,
      cacheWrite,
      ...(r.cacheWrite1h ? { cacheWrite1h: r.cacheWrite1h } : {}),
      line,
      subagent: !!r.subagent,
      ...(r.ci ? { ci: true } : {}),
      ...(r.runs ? { runs: r.runs } : {}),
      ...(r.at ? { at: r.at } : {}),
    };
  });
}

/**
 * One row per message id from LISTS in order: a later list's (or a later row's)
 * wins, keeping an earlier one's time and 1-hour write part when it has none (a
 * ledger row from before either was kept has neither).
 */
export function mergeRows<T extends Row>(...lists: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const list of lists)
    for (const r of list ?? []) {
      const was = byId.get(r.id);
      byId.set(
        r.id,
        was && ((was.at && !r.at) || (was.cacheWrite1h && !r.cacheWrite1h))
          ? {
              ...r,
              ...(r.at || !was.at ? {} : { at: was.at }),
              ...(r.cacheWrite1h || !was.cacheWrite1h ? {} : { cacheWrite1h: was.cacheWrite1h }),
            }
          : r,
      );
    }
  return [...byId.values()];
}

const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const FIRST_LINES = ["planning", "orchestration", "builder"];
const lineOrder = (line: string) =>
  FIRST_LINES.includes(line)
    ? FIRST_LINES.indexOf(line) - FIRST_LINES.length
    : Number(/\d+/.exec(line)?.[0] ?? 1e9);

/**
 * ROWS (attributed) summed: each line (planning, orchestration, the builder, the slices in
 * order) and the total, as tokens by model and the number of messages; and the
 * CI turns: `ci` (the four counts over rows marked ci), `ciShare` (their share
 * of all tokens, 0 to 1) and `ciRuns` (the runs requested). A row without `ci`
 * isn't a CI turn.
 */
export function summarise(rows: Row[]) {
  const lines = new Map<string, { line: string; messages: number; models: Record<string, Counts> }>();
  const total = { messages: 0, models: {} as Record<string, Counts> };
  const ci = zero();
  let ciRuns = 0;
  let all = 0;
  for (const r of rows) {
    for (const k of COUNTS) all += num(r[k]);
    if (r.ci) for (const k of COUNTS) ci[k] += num(r[k]);
    ciRuns += num(r.runs);
    const name = r.line ?? "orchestration";
    let l = lines.get(name);
    if (!l) lines.set(name, (l = { line: name, messages: 0, models: {} }));
    for (const into of [l, total]) {
      into.messages++;
      const m = (into.models[r.model] ??= zero());
      for (const k of COUNTS) m[k] += num(r[k]);
    }
  }
  return {
    lines: [...lines.values()].sort((a, b) => lineOrder(a.line) - lineOrder(b.line)),
    total,
    ci,
    ciShare: all ? sum(ci) / all : 0,
    ciRuns,
  };
}

const sum = (c: Counts) => COUNTS.reduce((n, k) => n + c[k], 0);

/** SUMMARY's CI turns as one line: their tokens, share, runs and tokens per run. */
export function formatCi(topic: string, s: Summary) {
  const tokens = sum(s.ci);
  const share = Math.round(s.ciShare * 1000) / 10;
  const perRun = s.ciRuns ? Math.round(tokens / s.ciRuns).toLocaleString("en-US") : "-";
  return `${topic}: CI turns ${tokens.toLocaleString("en-US")} (${share}%), ${s.ciRuns} run${s.ciRuns === 1 ? "" : "s"}, ${perRun} per run`;
}

/** SUMMARY as a table: a row per line and model, then the total's. */
export function formatSummary(topic: string, s: Summary) {
  const rows = [["", "model", ...COUNTS.map((k) => COUNT_NAMES[k])]];
  for (const l of [...s.lines, { line: "total", ...s.total }])
    for (const [model, c] of Object.entries(l.models).sort())
      rows.push([l.line, model, ...COUNTS.map((k) => c[k].toLocaleString("en-US"))]);
  if (rows.length === 1) return `${topic}: no transcripts or ledger rows`;
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const body = rows.map((r) =>
    r.map((cell, i) => (i < 2 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join("  "),
  );
  return [`${topic} (${s.total.messages} messages)`, ...body.map((l) => `  ${l.trimEnd()}`)].join("\n");
}

/** A topic's total as one line. */
export function formatTotal(topic: string, s: Summary) {
  const models = Object.entries(s.total.models)
    .sort()
    .map(([m, c]) => `${m} ${COUNTS.map((k) => `${COUNT_NAMES[k]} ${c[k]}`).join(", ")}`);
  return `${topic}: ${s.total.messages} messages${models.length ? `; ${models.join("; ")}` : ""}`;
}

// --- reading what's on disk ---

const readJson = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};
const list = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};
const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The start of SINCE's UTC day in ms, else 0 (no range). */
const startOf = (since: string | undefined) => (since ? Date.parse(`${since}T00:00:00Z`) : 0);

/**
 * Whether the file at PATH may hold a row on or after FROM (ms, from startOf): it was
 * last written then or later. A file last written before FROM holds no row after it.
 * FROM 0 (no range) takes every file.
 */
const writtenSince = (path: string, from: number) => {
  if (!from) return true;
  try {
    return statSync(path).mtimeMs >= from;
  } catch {
    return false;
  }
};

/** A transcript file, the session file it belongs to (itself, or its subagent's) and a subagent's meta.json. */
type TranscriptFile = { path: string; session: string; meta?: string };

/**
 * A projects FOLDER's transcript files: each session's .jsonl, and each
 * subagents/agent-*.jsonl with its meta.json's path. With SINCE (YYYY-MM-DD), only
 * the files last written on or after its UTC day's start (writtenSince).
 */
function transcriptFiles(folder: string, { since }: { since?: string } = {}): TranscriptFile[] {
  const from = startOf(since);
  const out: TranscriptFile[] = [];
  for (const f of list(folder)) {
    const path = join(folder, f);
    if (f.endsWith(".jsonl") && writtenSince(path, from)) out.push({ path, session: path });
    const subs = join(folder, f, "subagents");
    if (!isDir(subs)) continue;
    for (const s of list(subs).filter((n) => /^agent-.*\.jsonl$/.test(n)))
      if (writtenSince(join(subs, s), from))
        out.push({
          path: join(subs, s),
          session: `${path}.jsonl`,
          meta: join(subs, s.replace(/\.jsonl$/, ".meta.json")),
        });
  }
  return out;
}

/** FILES (transcriptFiles') parsed, as the worktree named WORKTREE's, each row with its session's file. */
const readFiles = (files: TranscriptFile[], worktree: string) =>
  files.map(({ path, session, meta }) => {
    const parsed = parseTranscript(readFileSync(path, "utf8"), {
      file: path,
      worktree,
      ...(meta ? { meta: readJson(meta) ?? {} } : {}),
    });
    return { ...parsed, rows: parsed.rows.map((r) => ({ ...r, session })) };
  });

/** The session file PATH's first prompt and start, from its head; the whole file only when its head holds no prompt. */
function sessionAt(path: string): Session {
  const head = headOf(path);
  let got = parseTranscript(head.text);
  if (!got.prompt && !head.whole) got = parseTranscript(readFileSync(path, "utf8"));
  return { session: path, prompt: got.prompt, start: got.start };
}

/**
 * The transcript files of one of TOPIC's worktree folders (topicFolders'; SLICE as there), split
 * by each session's own branch (theirs), its subagents with it: `own`, TOPIC's, and `others`,
 * another topic's whose worktree had the same name (RISA-4712). A session on no branch is the
 * folder's: judged by the first branch another session there names. With SINCE, a file last
 * written before its day is in neither (transcriptFiles).
 */
export function splitFolder(
  { folder, slice }: { folder: string; slice?: string },
  topic: string,
  { since, kinds = branchKinds() }: { since?: string; kinds?: ReturnType<typeof branchKinds> } = {},
) {
  const judged = new Map<string, boolean>();
  let ofFolder: string | undefined;
  const isOther = (session: string) => {
    let other = judged.get(session);
    if (other === undefined) {
      const own = branchOf(session);
      const branch = named(own) ? own : (ofFolder ??= branchesOf(folder).find(named) ?? own);
      judged.set(session, (other = theirs(branch, slice, topic, kinds)));
    }
    return other;
  };
  const files = transcriptFiles(folder, { since });
  return {
    own: files.filter((f) => !isOther(f.session)),
    others: files.filter((f) => isOther(f.session)),
  };
}

/** How much of a session file branchOf reads first: its branch is on its first lines. */
const HEAD_BYTES = 64 * 1024;

/** The first HEAD_BYTES of the file at PATH as text, and whether that is all of it. */
function headOf(path: string) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return { text: buf.toString("utf8", 0, n), whole: n < HEAD_BYTES };
  } finally {
    closeSync(fd);
  }
}

/** The first git branch TEXT's (JSONL) lines name, else "". Only a line that holds the key is parsed. */
function branchIn(text: string) {
  for (const line of text.split("\n")) {
    if (!line.includes('"gitBranch"')) continue;
    try {
      const { gitBranch } = JSON.parse(line) ?? {};
      if (gitBranch && typeof gitBranch === "string") return gitBranch;
    } catch {
      // fallback: a cut last line, or a malformed one, names no branch
    }
  }
  return "";
}

/**
 * The git branch the session file at PATH names first, else "" (a file that is gone, its
 * subagents still there, names none). Its head is read first; the whole file only when its head
 * names none.
 */
function branchOf(path: string) {
  try {
    const head = headOf(path);
    return branchIn(head.text) || (head.whole ? "" : branchIn(readFileSync(path, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return "";
    throw e;
  }
}

/** Whether a session named BRANCH: a detached checkout's HEAD says no more of its topic than none. */
const named = (branch: string) => !!branch && branch !== "HEAD";

/** Each branch FOLDER's session files name, once, in the files' order. */
const branchesOf = (folder: string) => [
  ...new Set(
    list(folder)
      .filter((n) => n.endsWith(".jsonl"))
      .map((n) => branchOf(join(folder, n)))
      .filter(Boolean),
  ),
];

/**
 * The Claude projects folders transcripts are read from: RISA_CLAUDE_PROJECTS alone when
 * set; else the `projects` folder of the current account (claudeProjects), of every
 * machine config account (`~` expanded) and of each repo's claudeConfigDir (one path or
 * each role's), the same folder by real path once and a missing one left out. No machine
 * config: the current folder alone. Throws MachineConfigError when the machine config
 * doesn't load.
 */
export function claudeProjectDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.RISA_CLAUDE_PROJECTS) return [env.RISA_CLAUDE_PROJECTS];
  const machine = loadMachineConfig({ env });
  const home = env.HOME || homedir();
  const configDirs = [
    ...accountsOf(machine).map((a) => a.dir.replace(/^~(?=\/)/, home)),
    ...(machine?.repos ?? []).flatMap((r) =>
      typeof r.claudeConfigDir === "string" ? [r.claudeConfigDir] : Object.values(r.claudeConfigDir ?? {}),
    ),
  ];
  const byReal = new Map<string, string>();
  for (const dir of [claudeProjects(env), ...configDirs.map((d) => join(d, "projects"))]) {
    let real;
    try {
      real = realpathSync(dir);
    } catch {
      continue;
    }
    if (!byReal.has(real) && isDir(real)) byReal.set(real, dir);
  }
  return [...byReal.values()];
}

/** PROJECTS (one projects folder or several) as a list. */
const foldersOf = (projects: string | string[]) => (Array.isArray(projects) ? projects : [projects]);

/** The projects folder name's start that MAIN's `.loops/<name>` worktrees share. */
export const loopsPrefix = (main: string) => `${projectFolder(join(main, ".loops"))}-`;

/**
 * The topic whose ledger reads the projects folder FOLDER (its sessions on that topic's
 * prd, plan or slice branch, in one of MAIN's `.loops` worktrees, as findTopics and
 * topicFolders map them; the first one a session names), else null: a hotfix worktree's, the main checkout's or another
 * repo's folder is no topic's.
 */
export function folderTopic(main: string, folder: string, kinds = branchKinds()) {
  if (!basename(folder).startsWith(loopsPrefix(main))) return null;
  for (const branch of branchesOf(folder)) {
    const topic = kinds.nameOf(branch, "prd") || kinds.nameOf(branch, "plan") || kinds.sliceOf(branch)?.topic;
    if (topic) return topic;
  }
  return null;
}

/**
 * MAIN's registry topics (the store's copy with inbox.planning: backlogText, parsed), else
 * an empty set. Reading it takes about half a second, so a caller asking of many
 * topics reads it once (registryOnce). Never throws: an unreadable registry is empty.
 */
export function registryTopics(main: string): Set<string> {
  try {
    const text = backlogText(loadConfig().config, main);
    const reg = text === null ? null : parseRegistry(text);
    return new Set(reg?.format === "new" ? reg.rows.map((r) => r.topic) : []);
  } catch {
    return new Set();
  }
}

/** MAIN's registryTopics, read on the first call only. */
export const registryOnce = (main: string) => {
  let topics: Set<string> | undefined;
  return () => (topics ??= registryTopics(main));
};

/**
 * Whether NAME is a topic in MAIN: a prd/<name> branch is there, or a registry row
 * (REGISTRY's topics, read only when there's no branch) names it. Never throws: an
 * unreadable registry or repo is no.
 */
export function isTopic(
  main: string,
  name: string,
  kinds = branchKinds(),
  registry = () => registryTopics(main),
) {
  try {
    execFileSync(
      "git",
      ["-C", main, "rev-parse", "--verify", "--quiet", `refs/heads/${kinds.branch("prd", name)}`],
      {
        stdio: "ignore",
      },
    );
    return true;
  } catch {
    /* no branch */
  }
  return registry().has(name);
}

/**
 * TOPIC's worktree a `.loops` worktree named REST is (WANT: TOPIC as REST spells it):
 * TOPIC, plan-<topic> unless PLANTOPIC, or <topic>-<n> with its slice n; null for none.
 */
function worktreeNamed(rest: string, want: string, topic: string, planTopic: boolean) {
  if (rest === want) return { worktree: topic };
  if (rest === `plan-${want}`) return planTopic ? null : { worktree: `plan-${topic}` };
  const slice = rest.startsWith(`${want}-`) ? /^(\d+)$/.exec(rest.slice(want.length + 1))?.[1] : undefined;
  return slice ? { worktree: `${topic}-${slice}`, slice } : null;
}

/**
 * Whether a worktree's session's BRANCH says it is another kind's: a <topic>-<n> worktree
 * (SLICE n) whose branch isn't TOPIC's slice n (topic <topic>-<n>'s own, say), or the
 * topic's or plan worktree on a slice branch. No branch: TOPIC's.
 */
function theirs(branch: string | null, slice: string | undefined, topic: string, kinds = branchKinds()) {
  const s = kinds.sliceOf(branch);
  return slice ? !!branch && !(s?.topic === topic && s.n === slice) : !!s;
}

/**
 * The projects folders of TOPIC's worktrees under PROJECTS (one folder or several), each with its
 * worktree's name, and its slice for a <topic>-<n> one: by the name alone, so one may hold
 * another topic's sessions (topic <topic>-<n>'s own, say), which splitFolder parts. The
 * plan-<topic> folder is left out when PLANTOPIC (plan-<topic> is a topic of its own). With
 * SINCE, so is a folder with no transcript file written on or after its day.
 */
export function topicFolders(
  main: string,
  topic: string,
  projects: string | string[],
  kinds = branchKinds(),
  planTopic = isTopic(main, `plan-${topic}`, kinds),
  since: string | undefined = undefined,
) {
  const prefix = loopsPrefix(main);
  const want = projectFolder(topic);
  const out: { folder: string; worktree: string; slice?: string }[] = [];
  for (const root of foldersOf(projects))
    for (const name of list(root)) {
      if (!name.startsWith(prefix)) continue;
      const folder = join(root, name);
      const named = worktreeNamed(name.slice(prefix.length), want, topic, planTopic);
      if (!named) continue;
      if (since && !transcriptFiles(folder, { since }).length) continue;
      out.push({ folder, ...named });
    }
  return out;
}

/**
 * The topics with transcripts under PROJECTS (one folder or several), by each of their sessions' prd or plan branch.
 * With SINCE (YYYY-MM-DD), only folders with a transcript file written on or after its
 * day count: a topic with none left has no row in the range.
 */
export function findTopics(
  main: string,
  projects: string | string[],
  kinds = branchKinds(),
  since: string | undefined = undefined,
) {
  const found = new Set<string>();
  const prefix = loopsPrefix(main);
  for (const root of foldersOf(projects))
    for (const name of list(root)) {
      if (!name.startsWith(prefix)) continue;
      if (since && !transcriptFiles(join(root, name), { since }).length) continue;
      for (const branch of branchesOf(join(root, name))) {
        const topic = kinds.nameOf(branch, "prd") ?? kinds.nameOf(branch, "plan");
        if (topic) found.add(topic);
      }
    }
  return [...found].sort();
}

const ledgerDir = (main: string) => join(main, ".loops/.cost");
export const ledgerPath = (main: string, topic: string) => join(ledgerDir(main), `${topic}.json`);

/** The ledger's rows for TOPIC, [] when there is none or it can't be read. */
export function readLedger(main: string, topic: string) {
  const rows = readJson(ledgerPath(main, topic))?.rows;
  return Array.isArray(rows) ? rows : [];
}

/**
 * TOPIC's transcript rows (attributed, one per message id, from every account's projects
 * folder: claudeProjectDirs; and one per Codex turn: codexRows), the malformed count, the files read,
 * and `others`: the ids of the messages in its folders' logs that are another topic's (splitFolder,
 * codexRows) and in none of its own, which a row stored under TOPIC may carry. With SINCE (YYYY-MM-DD), a file last written before its day isn't read.
 * REGISTRY gives the registry's topics (registryOnce shares one read across topics).
 */
export function transcriptRows(
  main: string,
  topic: string,
  env: NodeJS.ProcessEnv = process.env,
  { since, registry }: { since?: string; registry?: () => Set<string> } = {},
) {
  const kinds = branchKinds();
  const planTopic = isTopic(main, `plan-${topic}`, kinds, registry);
  const others = new Set<string>();
  const roots = claudeProjectDirs(env);
  // The own worktree's sessions in every account, those last written before SINCE too: a reviewer's
  // builder may be one.
  const sessions: Session[] = topicFolders(main, topic, roots, kinds, planTopic)
    .filter((f) => f.worktree === topic)
    .flatMap((f) => splitFolder(f, topic, { kinds }).own.filter((s) => !s.meta))
    .map(({ path }) => sessionAt(path));
  const parsed = [
    ...topicFolders(main, topic, roots, kinds, planTopic, since).flatMap((f) => {
      const { own, others: left } = splitFolder(f, topic, { since, kinds });
      for (const p of readFiles(left, f.worktree)) for (const r of p.rows) others.add(r.id);
      return readFiles(own, f.worktree);
    }),
    ...codexRows(main, topic, env, { since, planTopic, kinds, others, sessions }),
  ];
  const fresh = attribute(
    parsed.flatMap((p) => p.rows),
    topic,
    { planTopic, sessions },
  );
  for (const r of fresh) others.delete(r.id);
  return {
    rows: mergeRows(fresh),
    malformed: parsed.reduce((n, p) => n + p.malformed, 0),
    files: parsed.length,
    others,
  };
}

/** Codex's home the report reads: RISA_CODEX_HOME (tests), else codexHome (CODEX_HOME, else ~/.codex). */
export const reportCodexHome = (env: NodeJS.ProcessEnv = process.env) =>
  env.RISA_CODEX_HOME || codexHome(env);

/** PATH's real path, else PATH itself (a folder not made yet). */
const realOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The worktree name (TOPIC, plan-<topic> unless PLANTOPIC, <topic>-<n>) of a Codex log's
 * working folder CWD among MAIN's `.loops` worktrees (a folder inside one counts as it),
 * else null; `other` when its git BRANCH says the log is another topic's, as splitFolder
 * judges a Claude session (worktreeNamed, theirs).
 */
export function codexWorktree(
  main: string,
  topic: string,
  cwd: string | null,
  branch: string | null,
  kinds = branchKinds(),
  planTopic = false,
) {
  if (!cwd) return null;
  for (const root of new Set([join(main, ".loops"), join(realOr(main), ".loops")])) {
    if (!cwd.startsWith(`${root}/`)) continue;
    const named = worktreeNamed(cwd.slice(root.length + 1).split("/")[0], topic, topic, planTopic);
    if (named) return { worktree: named.worktree, other: theirs(branch, named.slice, topic, kinds) };
  }
  return null;
}

/**
 * TOPIC's Codex runs in MAIN as transcriptRows' parsed shape: per Codex log (codexLogs
 * under ENV's reportCodexHome) whose working folder is one of TOPIC's worktrees,
 * not another kind's by its branch (codexWorktree), a row per turn, its id the log's path and the turn's index: the
 * uncached input as input, the cached input as cache reads, output and reasoning as
 * output, no cache write, the turn's model (else the log's). With SINCE (YYYY-MM-DD), a
 * log last written before its day isn't read. No Codex home: none. The row ids of the logs
 * left out as another topic's go into OTHERS, and each log in TOPIC's own worktree into SESSIONS (one last
 * written before SINCE too, when a session there names no role).
 */
export function codexRows(
  main: string,
  topic: string,
  env: NodeJS.ProcessEnv = process.env,
  {
    since,
    planTopic = false,
    kinds = branchKinds(),
    others = new Set(),
    sessions = [],
  }: {
    since?: string;
    planTopic?: boolean;
    kinds?: ReturnType<typeof branchKinds>;
    others?: Set<string>;
    sessions?: Session[];
  } = {},
) {
  const from = startOf(since);
  const out: { rows: Row[]; malformed: number }[] = [];
  const home = reportCodexHome(env);
  const files = codexLogs({ home, ...(from ? { since: from } : {}) });
  for (const file of files) {
    let log;
    try {
      // The working folder is on the log's first lines: the whole log is read only when its
      // head is cut before it or it is one of TOPIC's.
      const head = headOf(file);
      const first = parseCodexLog(head.text);
      if (first.cwd && !codexWorktree(main, topic, first.cwd, first.branch, kinds, planTopic)) continue;
      log = head.whole ? parseCodexLog(head.text) : parseCodexLog(readFileSync(file, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") continue; // fallback: a log removed since the listing
      throw e;
    }
    const at = codexWorktree(main, topic, log.cwd, log.branch, kinds, planTopic);
    if (!at) continue;
    if (at.other) {
      for (const i of log.turns.keys()) others.add(`${file}#${i}`);
      continue;
    }
    const { worktree } = at;
    if (worktree === topic) sessions.push({ session: file, prompt: log.prompt, start: log.start ?? "" });
    const rows = log.turns.map((t, i): Row => ({
      id: `${file}#${i}`,
      model: t.model ?? log.model ?? "codex (no model)",
      input: t.input,
      output: t.output + t.reasoning,
      cacheRead: t.cachedInput,
      cacheWrite: 0,
      ...(t.at && Number.isFinite(Date.parse(t.at)) ? { at: new Date(t.at).toISOString() } : {}),
      file,
      worktree,
      subagent: false,
      session: file,
    }));
    out.push({ rows, malformed: 0 });
  }
  // A session in the range with no role of its own may follow a builder whose log is older: those
  // logs of TOPIC's own worktree give their prompt and start, never a row.
  if (from && sessions.some((s) => !roleOf(s.prompt))) {
    const read = new Set(files);
    for (const file of codexLogs({ home }).filter((f) => !read.has(f))) {
      try {
        const head = headOf(file);
        let log = parseCodexLog(head.text);
        const at = codexWorktree(main, topic, log.cwd, log.branch, kinds, planTopic);
        if (!at || at.other || at.worktree !== topic) continue;
        // Codex's own instructions come first, often longer than the head.
        if (!head.whole) log = parseCodexLog(readFileSync(file, "utf8"));
        sessions.push({ session: file, prompt: log.prompt, start: log.start ?? "" });
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e; // fallback: a log removed since the listing
      }
    }
  }
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Whether D is a real day as YYYY-MM-DD. */
export const isDay = (d: unknown): d is string =>
  typeof d === "string" &&
  DAY.test(d) &&
  !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
  new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** ROW's UTC day (YYYY-MM-DD), else null for an undated row. */
export const dayOf = (row: { at?: string | null }) =>
  row.at ? new Date(row.at).toISOString().slice(0, 10) : null;

/**
 * Whether ROW falls in the UTC days SINCE … UNTIL (inclusive). With neither every row
 * does; with either an undated row doesn't.
 */
export function inRange(
  row: { at?: string | null },
  { since, until }: { since?: string; until?: string } = {},
) {
  if (!since && !until) return true;
  const day = dayOf(row);
  return !!day && (!since || day >= since) && (!until || day <= until);
}

/**
 * PROJECT's rows for the report: the hub's (TOPIC's alone with it; costRows, filtered by
 * the range there) merged with the live transcripts of the worktrees not yet removed
 * (TOPIC's, else every topic findTopics sees), filtered by the same range; a message on
 * both counts once. Each row carries its topic. With SINCE, a transcript file last written
 * before its day isn't read, nor a topic with none left (RISA-1618). A hub row stored under a
 * topic whose own folders show the message is another's (transcriptRows' `others`) is left out,
 * never deleted (RISA-4712). The hub is read
 * first: HubDown or HubOld is thrown before any transcript is read. LIVE false (PROJECT isn't
 * MAIN's: the folders map by MAIN's config) reads the hub's rows alone.
 */
export function collect(
  main: string,
  project: string,
  {
    topic,
    since,
    until,
    env = process.env,
    hub,
    live: readLive = true,
  }: {
    topic?: string;
    since?: string;
    until?: string;
    env?: NodeJS.ProcessEnv;
    hub?: HubFn;
    live?: boolean;
  } = {},
) {
  const stored = costRows(project, { topic, since, until }, { env: hubEnv(env), hub });
  let malformed = 0;
  let files = 0;
  const registry = registryOnce(main);
  const topics = !readLive
    ? []
    : topic
      ? [topic]
      : findTopics(main, claudeProjectDirs(env), branchKinds(), since);
  const misplaced = new Map<string, Set<string>>();
  const live = topics.flatMap((t) => {
    const got = transcriptRows(main, t, env, { since, registry });
    misplaced.set(t, got.others);
    malformed += got.malformed;
    files += got.files;
    return got.rows.filter((r) => inRange(r, { since, until })).map((r) => ({ ...r, topic: t }));
  });
  const kept = stored.filter((r) => !misplaced.get(r.topic)?.has(r.id));
  return { rows: mergeRows<Row>(kept, live) as (Row & { topic: string })[], malformed, files };
}

/**
 * The topics of MAIN's ledger files (.loops/.cost/<topic>.json) PROJECT has no hub rows
 * for (costTopics): the ones `risa cost import` hasn't put there yet. No ledger files, no
 * hub call.
 */
export function notImported(
  main: string,
  project: string,
  { env = process.env, hub }: { env?: NodeJS.ProcessEnv; hub?: HubFn } = {},
) {
  const files: string[] = list(ledgerDir(main)).flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
  if (!files.length) return [];
  const have = new Set(costTopics(project, { env: hubEnv(env), hub }));
  return files.filter((t) => !have.has(t));
}

/**
 * ROWS summed per UTC day, the days in order and the undated last (day null).
 */
export function byDay(rows: Row[]) {
  const days = new Map<string | null, Row[]>();
  for (const r of rows) {
    const d = dayOf(r);
    if (!days.has(d)) days.set(d, []);
    days.get(d)?.push(r);
  }
  return [...days.keys()]
    .sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0))
    .map((day) => ({ day, ...summarise(days.get(day) ?? []) }));
}

/**
 * Whether ENV configures a hub: RISA_HUB_URL, else the machine config's hub.url
 * (hubEnv). With neither (the git-only mode) the ledger isn't recorded.
 */
export const hubConfigured = (env: NodeJS.ProcessEnv = process.env) => !!hubEnv(env)[HUB_VAR];

/**
 * Puts TOPIC's transcript rows on the hub as PROJECT's, each with its subagent mark (a
 * message put again replaces its row; one with no time keeps the stored time; a hub below
 * cost-kinds drops the mark); the row count. Writes no file.
 * Throws HubDown or HubOld from the put.
 */
export function writeLedger(
  main: string,
  project: string,
  topic: string,
  { env = process.env, hub }: { env?: NodeJS.ProcessEnv; hub?: HubFn } = {},
) {
  const { rows } = transcriptRows(main, topic, env);
  putCostRows(project, topic, rows, { env: hubEnv(env), hub });
  return rows.length;
}

/**
 * Checks the hub serves PROJECT's cost rows (one cost.topics call): throws HubDown or
 * HubOld when it can't.
 */
export function checkHub(
  project: string,
  { env = process.env, hub }: { env?: NodeJS.ProcessEnv; hub?: HubFn } = {},
) {
  costTopics(project, { env: hubEnv(env), hub });
}

/**
 * Puts each ledger file in MAIN (.loops/.cost/<topic>.json) on the hub as PROJECT's
 * rows for its topic: each row dated (and given its 1-hour write part) from the
 * topic's transcripts still on disk, by message id, else undated (the hub keeps a
 * time it already has). Reads the files, never writes them. Per topic in name order:
 * { topic, rows, dated }. Throws HubDown or HubOld from a put (on a down hub the first,
 * so nothing is put).
 */
export function importLedgers(
  main: string,
  project: string,
  { env = process.env, hub }: { env?: NodeJS.ProcessEnv; hub?: HubFn } = {},
) {
  const kinds = branchKinds();
  const topics = list(ledgerDir(main)).flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
  const registry = registryOnce(main);
  return topics.map((topic) => {
    const planTopic = isTopic(main, `plan-${topic}`, kinds, registry);
    const seen = new Map<string, Row>();
    for (const f of topicFolders(main, topic, claudeProjectDirs(env), kinds, planTopic))
      for (const p of readFiles(splitFolder(f, topic, { kinds }).own, f.worktree))
        for (const r of p.rows) seen.set(r.id, r);
    let dated = 0;
    const rows = readLedger(main, topic).map((r: Row) => {
      const t = seen.get(r.id);
      const at = r.at ?? t?.at;
      const cacheWrite1h = r.cacheWrite1h ?? t?.cacheWrite1h;
      if (at) dated++;
      return {
        ...r,
        line: r.line ?? "orchestration",
        ...(cacheWrite1h ? { cacheWrite1h } : {}),
        at: at ?? null,
      };
    });
    putCostRows(project, topic, rows, { env: hubEnv(env), hub });
    return { topic, rows: rows.length, dated };
  });
}

/**
 * The line a command fails with when the hub can't serve the cost rows (E, a HubDown or
 * HubOld): DONE says what didn't happen ("nothing was imported").
 */
export const hubDownLine = (e: unknown, done = "nothing was done") =>
  `cost: the hub is ${(e as any)?.name === "HubOld" ? "too old" : "down"}, and ${done}: the cost rows are kept on it (${e instanceof Error ? e.message : String(e)})`;

/**
 * Exits 1 naming the problem when the machine config doesn't load: the report and the
 * ledger read every account's folders from it (claudeProjectDirs), never a part of them.
 */
function projectDirsOrExit(env = process.env) {
  try {
    claudeProjectDirs(env);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(
      `cost: the machine config doesn't load, so not every account's transcripts can be read:\n${e.message}`,
    );
    process.exit(1);
  }
}

export const hubFault = (e: unknown) => ["HubDown", "HubOld"].includes((e as any)?.name);

const mainCheckout = (env = process.env) =>
  env.RISA_MAIN ||
  execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

const USAGE =
  "usage: cost.mjs report [<topic>] [--since <date>] [--until <date>] | [--day <date>] [--by-day] [--json] [--ci] [--ceilings] | cost.mjs report [...] --project <name> | --all | cost.mjs report --items [--since <date>] [--until <date>] [--json] | cost.mjs report import | cost.mjs ledger <topic> | cost.mjs ledger --standing [--backfill]";

const NO_HUB = "risa cost needs a hub (hub.url)";

const usage = (why: string = "") => {
  if (why) console.error(`cost: ${why}`);
  console.error(USAGE);
  process.exit(2);
};

/** ARGV after the command: its flags and the words left. */
function parseArgs(argv: string[]) {
  const flags = {
    json: false,
    ci: false,
    byDay: false,
    items: false,
    ceilings: false,
    since: undefined as string | undefined,
    until: undefined as string | undefined,
    day: undefined as string | undefined,
    project: undefined as string | undefined,
    all: false,
  };
  const words: string[] = [];
  let report = false; // a flag only the report takes
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") flags.json = true;
    else if (a === "--ci") flags.ci = true;
    else if (a === "--by-day") flags.byDay = report = true;
    else if (a === "--items") flags.items = report = true;
    else if (a === "--ceilings") flags.ceilings = report = true;
    else if (a === "--all") flags.all = report = true;
    else if (a === "--project") {
      const v = argv[++i];
      if (!v || v.startsWith("-")) usage("--project needs a project name");
      flags.project = v;
      report = true;
    } else if (a === "--since" || a === "--until" || a === "--day") {
      const v = argv[++i];
      if (!isDay(v)) usage(`${a} needs a date (YYYY-MM-DD)${v === undefined ? "" : `: ${v}`}`);
      flags[a.slice(2) as "since" | "until" | "day"] = v;
      report = true;
    } else if (a.startsWith("-")) usage(`unknown flag ${a}`);
    else words.push(a);
  }
  if (flags.day && (flags.since || flags.until))
    usage("--day is --since and --until in one: give one or the others");
  if (flags.day) flags.since = flags.until = flags.day;
  if (flags.project && flags.all) usage("--project names one project and --all every one: give one");
  if (flags.items && (flags.day || flags.byDay || flags.ci || flags.ceilings || words.length))
    usage("--items takes only --since, --until and --json");
  return { flags, words, report };
}

/**
 * The line `risa cost` writes to stderr (then exits 1) after a report over rows with a
 * model id loops/cost/token-price.ts doesn't price (unpricedModels), else "": weighted spend
 * is never silently wrong (RISA-1899). Nothing is looked up at run time.
 */
export function unpricedLine(rows: { model: string }[]) {
  const ids = unpricedModels(rows as any);
  return ids.length
    ? `cost: unpriced model ids: ${ids.join(", ")} (add them to loops/cost/token-price.ts)`
    : "";
}

/**
 * The checkout of the project named PROJECT on this machine: the machine config's repo
 * whose project config names it, else null (none does, or no machine config loads).
 */
export function checkoutOf(project: string, env: NodeJS.ProcessEnv = process.env): string | null {
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch {
    return null;
  }
  for (const r of machine?.repos ?? []) {
    try {
      const path = configIn(r.path);
      if (path && loadConfig({ path, env }).config.name === project) return r.path;
    } catch {
      /* not this one */
    }
  }
  return null;
}

/**
 * The line `--items` exits 1 with when F names a project other than CURRENT, or --all:
 * its ids, registry and trunk come from this checkout's config. Else "".
 */
function itemsElsewhere(f: Flags, current: string, env: NodeJS.ProcessEnv) {
  if (!f.items || !(f.all || (f.project && f.project !== current))) return "";
  const where = f.project ? (checkoutOf(f.project, env) ?? "its checkout") : "each project's checkout";
  return `cost: --items reads this checkout's project only; run it in ${where}`;
}

/**
 * The report (printReport), then the unpriced line on stderr and exit 1 when its rows
 * have a model id the price table lacks. OPTS inject the env and the hub call (tests).
 */
export function report(
  mainDir: string,
  topic: string | undefined,
  f: Flags,
  opts: { env?: NodeJS.ProcessEnv; hub?: HubFn; sizes?: Sizes } = {},
) {
  const env = opts.env ?? process.env;
  const current = loadConfigOrExit("cost", { env })!.config.name;
  const elsewhere = itemsElsewhere(f, current, env);
  if (elsewhere) {
    console.error(elsewhere);
    process.exit(1);
  }
  projectDirsOrExit(env);
  const rows = printReport(mainDir, topic, f, current, { env, hub: opts.hub, sizes: opts.sizes });
  const line = unpricedLine(rows);
  if (line) {
    console.error(line);
    process.exitCode = 1;
  }
}

/** FILE's text; "" when it is missing or unreadable. */
const readOrEmpty = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** DAY (YYYY-MM-DD) moved by N UTC days; undefined stays undefined. */
const shiftDay = (day: string | undefined, n: number) =>
  day ? new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10) : undefined;

/**
 * One project's report body: by topic or by day (or --items, this project's only), as
 * printed lines and the JSON body. WIDE: --items' rows for the lane-hours with a range,
 * collected a day wider each side, so a run crossing the range's edge is joined whole
 * before laneHours clips it (RISA-2248); without, ROWS.
 */
function reportBody(
  mainDir: string,
  topic: string | undefined,
  f: Flags,
  { rows, malformed, files }: ReturnType<typeof collect>,
  wide: Row[] = rows,
): { lines: string[]; json: object } {
  const range = { since: f.since, until: f.until };
  if (f.items) {
    const { config } = loadConfig();
    const texts = [
      backlogText(config, mainDir, { fetch: false }),
      archiveText(config, mainDir, { fetch: false }),
    ];
    const ids = backlogIds(config);
    const items = texts.flatMap((t) => (t === null ? [] : parseBacklog(t, { lenient: true }).items));
    const kinds = topicKinds(...texts);
    const result = costPerItem({
      rows,
      landed: landedByDay(mainDir, branchKinds().trunk, { ...range, ids }),
      itemTopic: itemTopics(items, ids),
      kinds,
      hours: laneHours(wide, { kinds, ...range }),
    });
    const churn = churnByTopic({
      runLog: readOrEmpty(runLogPath(process.env, mainDir)),
      checkLog: readOrEmpty(process.env.RISA_CHECK_LOG || join(mainDir, ".loops", ".check-times.log")),
      ...range,
    });
    const list = topicChurn({ rows, churn });
    const byTopic = Object.fromEntries(list.map(({ topic, ...t }) => [topic, t]));
    return {
      lines: [formatItems(result), ...formatTopicChurn(list)],
      json: { ...result, byTopic },
    };
  }
  const one = f.ci ? formatCi : formatTotal;
  if (f.byDay) {
    const days = byDay(rows);
    const label = (d: string | null) => `${topic ? `${topic} ` : ""}${d ?? "undated"}`;
    return {
      lines: days.length ? days.map((d) => one(label(d.day), d)) : ["cost: no rows in that range"],
      json: { ...(topic ? { topic } : {}), days },
    };
  }
  if (topic) {
    const s = summarise(rows);
    const lines = [f.ci ? formatCi(topic, s) : formatSummary(topic, s)];
    if (malformed && !f.ci) lines.push(`  ${malformed} malformed line${malformed === 1 ? "" : "s"} skipped`);
    return { lines, json: { topic, ...s, malformed, files } };
  }
  const byTopic = new Map<string, Row[]>();
  for (const r of rows) {
    if (!byTopic.has(r.topic)) byTopic.set(r.topic, []);
    byTopic.get(r.topic)?.push(r);
  }
  const all = [...byTopic.keys()].sort().map((t) => ({ topic: t, ...summarise(byTopic.get(t) ?? []) }));
  return {
    lines: all.length ? all.map((t) => one(t.topic, t)) : ["cost: no topics with cost rows or transcripts"],
    json: { topics: all, malformed },
  };
}

/**
 * The report: the hub's rows and the live transcripts, by topic or by day, then the
 * not-imported line (CURRENT's, this checkout's project); returns its rows. --project
 * reads that project's rows, --all each project's on the hub under a `== <project> ==`
 * line; a project not CURRENT's is the hub's rows alone (collect's LIVE false), said by a
 * `cost: <project>: hub rows only` line.
 */
function printReport(
  mainDir: string,
  topic: string | undefined,
  f: Flags,
  current: string,
  { env, hub, sizes: measures }: { env: NodeJS.ProcessEnv; hub?: HubFn; sizes?: Sizes },
) {
  if (!hubConfigured(env)) {
    console.error(NO_HUB);
    process.exit(1);
  }
  const range = { since: f.since, until: f.until };
  let reports!: { project: string; live: boolean; got: ReturnType<typeof collect>; wide?: Row[] }[];
  let missing!: string[];
  try {
    const projects = f.all ? costProjects({ env: hubEnv(env), hub }) : [f.project ?? current];
    reports = projects.map((project) => {
      const live = project === current;
      const got = collect(mainDir, project, { topic, ...range, env, hub, live });
      // --items with a range: the lane-hours' rows, a day wider each side (RISA-2248).
      const wideRange = { since: shiftDay(f.since, -1), until: shiftDay(f.until, 1) };
      const wide =
        f.items && (f.since || f.until)
          ? collect(mainDir, project, { topic, ...wideRange, env, hub, live }).rows
          : undefined;
      return { project, live, got, wide };
    });
    missing = notImported(mainDir, current, { env, hub });
  } catch (e) {
    if (!hubFault(e)) throw e;
    console.error(hubDownLine(e, "nothing was reported"));
    process.exit(1);
  }
  const rows = reports.flatMap((r) => r.got.rows);
  // This checkout's size and speed numbers (RISA-2923), never another project's.
  const sizes = !measures || (f.project && f.project !== current) ? null : measures.ceilings(mainDir);
  const hubOnly = (project: string) => `cost: ${project}: hub rows only`;
  if (f.json) {
    const bodies = reports.map((r) => ({
      ...(f.project || f.all ? { project: r.project, hubOnly: !r.live } : {}),
      ...reportBody(mainDir, topic, f, r.got, r.wide).json,
    }));
    const body = f.all ? { projects: bodies } : bodies[0];
    const extra = sizes ? { ceilings: sizes } : {};
    console.log(JSON.stringify({ ...range, ...body, notImported: missing, ...extra }, null, 2));
    return rows;
  }
  const lines = reports.flatMap((r) => [
    ...(f.all ? [`== ${r.project} ==`] : []),
    ...(r.live ? [] : [hubOnly(r.project)]),
    ...reportBody(mainDir, topic, f, r.got, r.wide).lines,
  ]);
  if (f.all && !reports.length) lines.push("cost: no projects with cost rows on the hub");
  if (missing.length) lines.push(`not in the hub yet: ${missing.join(", ")} (risa cost import)`);
  if (sizes && measures) lines.push(...measures.formatCeilings(sizes));
  console.log(lines.join("\n"));
  return rows;
}

/** The standing sweep: quiet unless it put rows, a fresh run held the lock, or the hub failed it. */
function standing(mainDir: string, backfill = false) {
  if (backfill) {
    const got = backfillNamed(mainDir);
    if (got.status === "running") {
      console.error("cost: a standing sweep is running and held its lock; rerun the backfill once it ends");
      process.exit(1);
    }
    console.log(
      `cost: tagged ${(got as { tagged: number }).tagged} of ${(got as { found: number }).found} named backlog transcripts`,
    );
  }
  if (!hubConfigured()) return;
  const project = loadConfigOrExit("cost")!.config.name;
  let got!: ReturnType<typeof sweepStanding>;
  try {
    got = sweepStanding({ main: mainDir, project });
  } catch (e) {
    if (!hubFault(e)) throw e;
    console.error(hubDownLine(e, "the standing rows weren't put (the next sweep retries)"));
    process.exit(1);
  }
  if (got.status === "running") console.log("cost: sweep running");
  else if (got.status === "put")
    console.log(
      `cost: ${got.rows} standing messages from ${got.files} transcripts on the hub for ${project}`,
    );
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "-h" || cmd === "--help") return console.log(USAGE);
  if (cmd === "ledger" && rest.includes("--standing")) {
    const backfill = rest.includes("--backfill");
    if (rest.length > (backfill ? 2 : 1)) usage("ledger --standing takes only --backfill");
    return standing(mainCheckout(), backfill);
  }
  if (!["report", "ledger"].includes(cmd)) usage();
  const { flags, words, report: reportOnly } = parseArgs(rest);
  if (words.length > 1 || (cmd !== "report" && (reportOnly || flags.json || flags.ci))) usage();
  const mainDir = mainCheckout();
  const [topic] = words;
  if (cmd === "report" && topic === "import") {
    if (rest.length > 1) usage();
    if (!hubConfigured()) {
      console.error(NO_HUB);
      process.exit(1);
    }
    projectDirsOrExit();
    const project = loadConfigOrExit("cost")!.config.name;
    let counts!: ReturnType<typeof importLedgers>;
    try {
      counts = importLedgers(mainDir, project);
    } catch (e) {
      if (!hubFault(e)) throw e;
      console.error(hubDownLine(e, "nothing was imported"));
      process.exit(1);
    }
    if (!counts.length) return console.log(`cost: no ledger files in ${ledgerDir(mainDir)}`);
    for (const c of counts) console.log(`${c.topic}: ${c.rows} rows, ${c.dated} dated`);
    return;
  }
  if (cmd === "ledger") {
    if (!topic) usage();
    projectDirsOrExit();
    const project = loadConfigOrExit("cost")!.config.name;
    let n;
    try {
      n = writeLedger(mainDir, project, topic);
    } catch (e) {
      if (!hubFault(e)) throw e;
      console.error(hubDownLine(e, `${topic}'s cost rows weren't put`));
      process.exit(1);
    }
    return console.log(`cost: ${n} messages of ${topic} on the hub for ${project}`);
  }
  if (!flags.ceilings) return report(mainDir, topic, flags);
  return import("./ceilings.ts").then((sizes) => report(mainDir, topic, flags, { sizes }));
}

if (isMain(import.meta.url)) main();
