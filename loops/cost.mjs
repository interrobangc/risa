#!/usr/bin/env node
// The cost record (RISA-560): tokens by model for each PRD's planning, its
// orchestration and each slice, from Claude Code's transcripts and the ledger.
//
//   node loops/cost.mjs report [<topic>] [--json]   the table (no topic: one total line per topic)
//   node loops/cost.mjs report [<topic>] --ci       the CI turns' price, a line per topic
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
//   node loops/cost.mjs report ... --project <name> | --all   another project's rows, or each
//     project's with rows (costProjects) under a `== <project> ==` line (RISA-1895): hub rows
//     only for any project but this checkout's (`cost: <project>: hub rows only`), since the
//     live read maps folders by this checkout's config; --items refuses either but this
//     project's (its ids, registry and trunk are this checkout's), naming the checkout to run it in
//   node loops/cost.mjs report --items [--since <date>] [--until <date>] [--json]
//     weighted tokens per landed item, a line per day and kind (fix, design, feature,
//     hotfix, side, standing-session), the velocity review (items per working lane-hour,
//     cost/lane-hours.ts) and a total (cost/cost-items.ts): the same rows, the trunk's landings
//     and the registry's kinds; then a line per topic, its weighted spend beside its test
//     churn (cost/cost-churn.ts, from this machine's run log and check log: RISA_RUN_LOG,
//     RISA_CHECK_LOG, else <main>/.loops/), and --json's byTopic, keyed by topic
//     Every report form, after printing, writes `cost: unpriced model ids: …` to stderr and
//     exits 1 when its rows have a model id loops/cost/token-price.ts doesn't price (RISA-1899)
//   node loops/cost.mjs ledger <topic>              put the topic's transcript rows on the hub
//   node loops/cost.mjs ledger --standing           the standing sweep (cost/cost-standing.ts): the
//                                                   tagged backlog, inbox, coordinator, tender,
//                                                   hotfix, side and recovery transcripts changed
//                                                   since its last run; quiet
//                                                   with nothing to put or no hub configured;
//                                                   --backfill first tags the named backlog
//                                                   sessions' older transcripts (backfillNamed)
//   node loops/cost.mjs hub-check                   0: the hub serves the cost rows; 3: no hub
//                                                   configured; 1: the hub-down line
//   node loops/cost.mjs report import               put every ledger file's rows on the hub
//                                                   (importLedgers), the files left as they are
//
// A topic's transcripts are in the projects folders of its worktrees
// (<main>/.loops/<topic>, plan-<topic>, <topic>-<n>, in Claude Code's encoding:
// every character but a letter or digit as `-`), each session's .jsonl and the
// subagents/agent-*.jsonl beside it with its meta.json. A plan-<topic> folder is
// the planning only while no registry row or prd/plan-<topic> branch makes
// plan-<topic> a topic of its own (isTopic). The projects folders are every Claude
// account's on the machine (claudeProjectDirs, RISA-1891): RISA_CLAUDE_PROJECTS alone when
// set, else the machine config's accounts', its repos' claudeConfigDir's and the current
// one's (host.mjs's claudeProjects), each read once. The ledger keeps the rows (by message id: model, the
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
// The pure parts (parseTranscript, attribute, mergeRows, summarise) take what the
// CLI read; the CLI only reads, and writes only the hub's cost rows. The hub is
// RISA_HUB_URL, else the machine config's hub.url (live-backend.mjs hubEnv); with
// neither, no hub is configured (the git-only mode), which isn't a down hub.
// The main checkout is RISA_MAIN, else the first worktree of this repo.
import { execFileSync } from "node:child_process";
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./shared/is-main.mjs";
import { parseRegistry } from "../backlog/registry.mjs";
import { archiveText, backlogText } from "../backlog/backlog-home.mjs";
import { parse as parseBacklog } from "../backlog/format.mjs";
import { backlogIds, branchKinds, configIn, loadConfig, loadConfigOrExit } from "./config.mjs";
import {
  costPerItem,
  formatItems,
  formatTopicChurn,
  itemTopics,
  landedByDay,
  topicChurn,
  topicKinds,
} from "./cost/cost-items.ts";
import { churnByTopic } from "./cost/cost-churn.ts";
import { runLogPath } from "./landing/run-log.mjs";
import { laneHours } from "./cost/lane-hours.ts";
import { claudeProjects, projectFolder } from "./host.mjs";
import { backfillNamed, sweepStanding } from "./cost/cost-standing.ts";
import { costProjects, costRows, costTopics, putCostRows } from "./cost/hub-cost.ts";
import { hubEnv } from "./store/live-backend.mjs";
import { HUB_VAR, MachineConfigError, accountsOf, loadMachineConfig } from "./machine.mjs";
import { tokensOf, unpricedModels } from "./cost/token-price.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The four counts, in the order the table shows them. */
export const COUNTS = /** @type {const} */ (["input", "output", "cacheRead", "cacheWrite"]);
const COUNT_NAMES = { input: "input", output: "output", cacheRead: "cache read", cacheWrite: "cache write" };

/**
 * @typedef {{ input: number, output: number, cacheRead: number, cacheWrite: number }} Counts
 * @typedef {typeof import("./cost/ceilings.ts")} Sizes
 * @typedef {Counts & { id: string, model: string, file?: string, worktree?: string,
 *   subagent?: boolean, description?: string, prompt?: string, line?: string,
 *   ci?: boolean, runs?: number, cacheWrite1h?: number, at?: string }} Row
 */

/** A CI or sync command in a Bash command: risa's (or prd.sh's) ci run, ci gate, ci status, sync or land. */
export const CI_COMMAND = /\b(?:risa|prd\.sh)\s+(?:ci\s+(?:run|gate|status)|sync|land)\b/;
/** A call that requests a CI run: ci run or land. */
const RUN_COMMAND = /\b(?:risa|prd\.sh)\s+(?:ci\s+run|land)\b/g;

/** A message's Bash tool_use blocks, as [block id, command]. */
const bashCalls = (/** @type {unknown} */ content) =>
  Array.isArray(content)
    ? content
        .filter((b) => b?.type === "tool_use" && b.name === "Bash" && typeof b.input?.command === "string")
        .map((b, i) => [String(b.id ?? i), /** @type {string} */ (b.input.command)])
    : [];

const num = (/** @type {unknown} */ v) => (typeof v === "number" && v > 0 ? v : 0);

/** The text of a user message's content: a string, or its text blocks joined. */
const textOf = (/** @type {unknown} */ content) =>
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
 * user prompt (on each row too), the first git branch seen, and how many lines
 * weren't JSON. Claude Code's own <synthetic> replies aren't billed and are left out.
 * @param {string} text
 * @param {{ file?: string, worktree?: string, meta?: { description?: string } | null }} [opts]
 */
export function parseTranscript(text, { file = "", worktree = "", meta = null } = {}) {
  /** @type {Map<string, Row>} */
  const byId = new Map();
  let malformed = 0;
  let prompt = "";
  let branch = "";
  /** By message id, its CI calls by tool_use id: the runs each requests. */
  /** @type {Map<string, Map<string, number>>} */
  const ciCalls = new Map();
  /** @type {string[]} */
  const order = []; // message ids by first line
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
  return { rows, malformed, prompt, branch };
}

const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * ROWS with the line of TOPIC each belongs to: a plan-<topic> worktree's are
 * "planning"; a subagent's go to the slice its description names (`slice 2`),
 * else the slice worktree its first prompt names (.loops/<topic>-<n>); a slice
 * worktree's own session to its slice; the rest are "orchestration". A row that
 * already has a line (the ledger's) keeps it. With PLANTOPIC (plan-<topic> is a
 * topic of its own: planTopic), a plan-<topic> worktree's rows are that topic's,
 * not this one's planning, and are left out. Each row out is the ledger's shape:
 * id, model, the four counts, line, subagent (true for a subagents/agent-*.jsonl
 * transcript's row, else false), and cacheWrite1h, ci, runs and at when set.
 * @param {Row[]} rows
 * @param {string} topic
 * @param {{ planTopic?: boolean }} [opts]
 */
export function attribute(rows, topic, { planTopic = false } = {}) {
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
 * @param {...Row[]} lists
 */
export function mergeRows(...lists) {
  /** @type {Map<string, Row>} */
  const byId = new Map();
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
const lineOrder = (/** @type {string} */ line) =>
  line === "planning" ? -2 : line === "orchestration" ? -1 : Number(/\d+/.exec(line)?.[0] ?? 1e9);

/**
 * ROWS (attributed) summed: each line (planning, orchestration, the slices in
 * order) and the total, as tokens by model and the number of messages; and the
 * CI turns: `ci` (the four counts over rows marked ci), `ciShare` (their share
 * of all tokens, 0 to 1) and `ciRuns` (the runs requested). A row without `ci`
 * isn't a CI turn.
 * @param {Row[]} rows
 */
export function summarise(rows) {
  /** @type {Map<string, { line: string, messages: number, models: Record<string, Counts> }>} */
  const lines = new Map();
  const total = { messages: 0, models: /** @type {Record<string, Counts>} */ ({}) };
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

const sum = (/** @type {Counts} */ c) => COUNTS.reduce((n, k) => n + c[k], 0);

/** SUMMARY's CI turns as one line: their tokens, share, runs and tokens per run. */
export function formatCi(/** @type {string} */ topic, /** @type {ReturnType<typeof summarise>} */ s) {
  const tokens = sum(s.ci);
  const share = Math.round(s.ciShare * 1000) / 10;
  const perRun = s.ciRuns ? Math.round(tokens / s.ciRuns).toLocaleString("en-US") : "-";
  return `${topic}: CI turns ${tokens.toLocaleString("en-US")} (${share}%), ${s.ciRuns} run${s.ciRuns === 1 ? "" : "s"}, ${perRun} per run`;
}

/** SUMMARY as a table: a row per line and model, then the total's. */
export function formatSummary(/** @type {string} */ topic, /** @type {ReturnType<typeof summarise>} */ s) {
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
export function formatTotal(/** @type {string} */ topic, /** @type {ReturnType<typeof summarise>} */ s) {
  const models = Object.entries(s.total.models)
    .sort()
    .map(([m, c]) => `${m} ${COUNTS.map((k) => `${COUNT_NAMES[k]} ${c[k]}`).join(", ")}`);
  return `${topic}: ${s.total.messages} messages${models.length ? `; ${models.join("; ")}` : ""}`;
}

// --- reading what's on disk ---

const readJson = (/** @type {string} */ path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};
const list = (/** @type {string} */ dir) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};
const isDir = (/** @type {string} */ p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The start of SINCE's UTC day in ms, else 0 (no range). */
const startOf = (/** @type {string | undefined} */ since) => (since ? Date.parse(`${since}T00:00:00Z`) : 0);

/**
 * Whether the file at PATH may hold a row on or after FROM (ms, from startOf): it was
 * last written then or later. A file last written before FROM holds no row after it.
 * FROM 0 (no range) takes every file.
 */
const writtenSince = (/** @type {string} */ path, /** @type {number} */ from) => {
  if (!from) return true;
  try {
    return statSync(path).mtimeMs >= from;
  } catch {
    return false;
  }
};

/**
 * A projects FOLDER's transcript files: each session's .jsonl, and each
 * subagents/agent-*.jsonl with its meta.json's path. With SINCE (YYYY-MM-DD), only
 * the files last written on or after its UTC day's start (writtenSince).
 * @param {string} folder @param {{ since?: string }} [opts]
 * @returns {{ path: string, meta?: string }[]}
 */
function transcriptFiles(folder, { since } = {}) {
  const from = startOf(since);
  /** @type {{ path: string, meta?: string }[]} */
  const out = [];
  for (const f of list(folder)) {
    const path = join(folder, f);
    if (f.endsWith(".jsonl") && writtenSince(path, from)) out.push({ path });
    const subs = join(folder, f, "subagents");
    if (!isDir(subs)) continue;
    for (const s of list(subs).filter((n) => /^agent-.*\.jsonl$/.test(n)))
      if (writtenSince(join(subs, s), from))
        out.push({ path: join(subs, s), meta: join(subs, s.replace(/\.jsonl$/, ".meta.json")) });
  }
  return out;
}

/**
 * A projects FOLDER's transcripts for the worktree named WORKTREE, parsed: each
 * session's .jsonl, and each subagents/agent-*.jsonl with its meta.json. With SINCE,
 * a file last written before its day isn't read (transcriptFiles).
 * @param {string} folder @param {string} worktree @param {{ since?: string }} [opts]
 */
export function readFolder(folder, worktree, { since } = {}) {
  return transcriptFiles(folder, { since }).map(({ path, meta }) =>
    parseTranscript(readFileSync(path, "utf8"), {
      file: path,
      worktree,
      ...(meta ? { meta: readJson(meta) ?? {} } : {}),
    }),
  );
}

/** How much of a session file branchOf reads first: its branch is on its first lines. */
const HEAD_BYTES = 64 * 1024;

/** The first HEAD_BYTES of the file at PATH as text, and whether that is all of it. */
function headOf(/** @type {string} */ path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return { text: buf.toString("utf8", 0, n), whole: n < HEAD_BYTES };
  } finally {
    closeSync(fd);
  }
}

/**
 * The first git branch a FOLDER's session transcripts name, else "". Each file's head
 * is read first (a cut last line is only malformed); the whole file only when its head
 * names none.
 */
function branchOf(/** @type {string} */ folder) {
  for (const f of list(folder).filter((n) => n.endsWith(".jsonl"))) {
    const path = join(folder, f);
    const head = headOf(path);
    const b =
      parseTranscript(head.text).branch ||
      (head.whole ? "" : parseTranscript(readFileSync(path, "utf8")).branch);
    if (b) return b;
  }
  return "";
}

/**
 * The Claude projects folders transcripts are read from: RISA_CLAUDE_PROJECTS alone when
 * set; else the `projects` folder of the current account (claudeProjects), of every
 * machine config account (`~` expanded) and of each repo's claudeConfigDir (one path or
 * each role's), the same folder by real path once and a missing one left out. No machine
 * config: the current folder alone. Throws MachineConfigError when the machine config
 * doesn't load.
 * @param {NodeJS.ProcessEnv} [env] @returns {string[]}
 */
export function claudeProjectDirs(env = process.env) {
  if (env.RISA_CLAUDE_PROJECTS) return [env.RISA_CLAUDE_PROJECTS];
  const machine = loadMachineConfig({ env });
  const home = env.HOME || homedir();
  const configDirs = [
    ...accountsOf(machine).map((a) => a.dir.replace(/^~(?=\/)/, home)),
    ...(machine?.repos ?? []).flatMap((r) =>
      typeof r.claudeConfigDir === "string" ? [r.claudeConfigDir] : Object.values(r.claudeConfigDir ?? {}),
    ),
  ];
  /** @type {Map<string, string>} */
  const byReal = new Map();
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
const foldersOf = (/** @type {string | string[]} */ projects) =>
  Array.isArray(projects) ? projects : [projects];

/** The projects folder name's start that MAIN's `.loops/<name>` worktrees share. */
export const loopsPrefix = (/** @type {string} */ main) => `${projectFolder(join(main, ".loops"))}-`;

/**
 * The topic whose ledger reads the projects folder FOLDER (its sessions on that topic's
 * prd, plan or slice branch, in one of MAIN's `.loops` worktrees, as findTopics and
 * topicFolders map them), else null: a hotfix worktree's, the main checkout's or another
 * repo's folder is no topic's.
 */
export function folderTopic(/** @type {string} */ main, /** @type {string} */ folder, kinds = branchKinds()) {
  if (!basename(folder).startsWith(loopsPrefix(main))) return null;
  const branch = branchOf(folder);
  return kinds.nameOf(branch, "prd") || kinds.nameOf(branch, "plan") || kinds.sliceOf(branch)?.topic || null;
}

/**
 * MAIN's registry topics (the store's copy with inbox.planning: backlogText, parsed), else
 * an empty set. Reading it takes about half a second, so a caller asking of many
 * topics reads it once (registryOnce). Never throws: an unreadable registry is empty.
 * @param {string} main @returns {Set<string>}
 */
export function registryTopics(main) {
  try {
    const text = backlogText(loadConfig().config, main);
    const reg = text === null ? null : parseRegistry(text);
    return new Set(reg?.format === "new" ? reg.rows.map((r) => r.topic) : []);
  } catch {
    return new Set();
  }
}

/** MAIN's registryTopics, read on the first call only. */
export const registryOnce = (/** @type {string} */ main) => {
  /** @type {Set<string> | undefined} */
  let topics;
  return () => (topics ??= registryTopics(main));
};

/**
 * Whether NAME is a topic in MAIN: a prd/<name> branch is there, or a registry row
 * (REGISTRY's topics, read only when there's no branch) names it. Never throws: an
 * unreadable registry or repo is no.
 */
export function isTopic(
  /** @type {string} */ main,
  /** @type {string} */ name,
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
 * The projects folders of TOPIC's worktrees under PROJECTS (one folder or several), each with its
 * worktree's name. A folder whose sessions' branch says it is another kind (a
 * <topic>-<n> folder that is topic <topic>-<n>'s own, say) is left out, and so
 * is the plan-<topic> folder when PLANTOPIC (plan-<topic> is a topic of its own). With
 * SINCE, so is a folder with no transcript file written on or after its day.
 */
export function topicFolders(
  /** @type {string} */ main,
  /** @type {string} */ topic,
  /** @type {string | string[]} */ projects,
  kinds = branchKinds(),
  planTopic = isTopic(main, `plan-${topic}`, kinds),
  /** @type {string | undefined} */ since = undefined,
) {
  const prefix = loopsPrefix(main);
  const want = projectFolder(topic);
  /** @type {{ folder: string, worktree: string }[]} */
  const out = [];
  for (const root of foldersOf(projects))
    for (const name of list(root)) {
      if (!name.startsWith(prefix)) continue;
      const rest = name.slice(prefix.length);
      const folder = join(root, name);
      const slice = rest.startsWith(`${want}-`)
        ? /^(\d+)$/.exec(rest.slice(want.length + 1))?.[1]
        : undefined;
      const worktree =
        rest === want
          ? topic
          : rest === `plan-${want}` && !planTopic
            ? `plan-${topic}`
            : slice
              ? `${topic}-${slice}`
              : null;
      if (!worktree) continue;
      if (since && !transcriptFiles(folder, { since }).length) continue;
      const branch = branchOf(folder);
      const s = kinds.sliceOf(branch);
      const theirs = slice ? !!branch && !(s?.topic === topic && s.n === slice) : !!s;
      if (theirs) continue;
      out.push({ folder, worktree });
    }
  return out;
}

/**
 * The topics with transcripts under PROJECTS (one folder or several), by their sessions' prd or plan branch.
 * With SINCE (YYYY-MM-DD), only folders with a transcript file written on or after its
 * day count: a topic with none left has no row in the range.
 */
export function findTopics(
  /** @type {string} */ main,
  /** @type {string | string[]} */ projects,
  kinds = branchKinds(),
  /** @type {string | undefined} */ since = undefined,
) {
  const found = new Set();
  const prefix = loopsPrefix(main);
  for (const root of foldersOf(projects))
    for (const name of list(root)) {
      if (!name.startsWith(prefix)) continue;
      if (since && !transcriptFiles(join(root, name), { since }).length) continue;
      const branch = branchOf(join(root, name));
      const topic = kinds.nameOf(branch, "prd") ?? kinds.nameOf(branch, "plan");
      if (topic) found.add(topic);
    }
  return [...found].sort();
}

const ledgerDir = (/** @type {string} */ main) => join(main, ".loops/.cost");
export const ledgerPath = (/** @type {string} */ main, /** @type {string} */ topic) =>
  join(ledgerDir(main), `${topic}.json`);

/** The ledger's rows for TOPIC, [] when there is none or it can't be read. */
export function readLedger(/** @type {string} */ main, /** @type {string} */ topic) {
  const rows = readJson(ledgerPath(main, topic))?.rows;
  return Array.isArray(rows) ? rows : [];
}

/**
 * TOPIC's transcript rows (attributed, one per message id, from every account's projects
 * folder: claudeProjectDirs), the malformed count and the files read. With SINCE (YYYY-MM-DD), a file last written before its day isn't read.
 * REGISTRY gives the registry's topics (registryOnce shares one read across topics).
 * @param {string} main @param {string} topic @param {NodeJS.ProcessEnv} [env]
 * @param {{ since?: string, registry?: () => Set<string> }} [opts]
 */
export function transcriptRows(main, topic, env = process.env, { since, registry } = {}) {
  const kinds = branchKinds();
  const planTopic = isTopic(main, `plan-${topic}`, kinds, registry);
  const parsed = topicFolders(main, topic, claudeProjectDirs(env), kinds, planTopic, since).flatMap(
    ({ folder, worktree }) => readFolder(folder, worktree, { since }),
  );
  const fresh = attribute(
    parsed.flatMap((p) => p.rows),
    topic,
    { planTopic },
  );
  return {
    rows: mergeRows(fresh),
    malformed: parsed.reduce((n, p) => n + p.malformed, 0),
    files: parsed.length,
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Whether D is a real day as YYYY-MM-DD. */
export const isDay = (/** @type {unknown} */ d) =>
  typeof d === "string" &&
  DAY.test(d) &&
  !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
  new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** ROW's UTC day (YYYY-MM-DD), else null for an undated row. @param {{ at?: string | null }} row */
export const dayOf = (row) => (row.at ? new Date(row.at).toISOString().slice(0, 10) : null);

/**
 * Whether ROW falls in the UTC days SINCE … UNTIL (inclusive). With neither every row
 * does; with either an undated row doesn't.
 * @param {{ at?: string | null }} row @param {{ since?: string, until?: string }} [range]
 */
export function inRange(row, { since, until } = {}) {
  if (!since && !until) return true;
  const day = dayOf(row);
  return !!day && (!since || day >= since) && (!until || day <= until);
}

/**
 * PROJECT's rows for the report: the hub's (TOPIC's alone with it; costRows, filtered by
 * the range there) merged with the live transcripts of the worktrees not yet removed
 * (TOPIC's, else every topic findTopics sees), filtered by the same range; a message on
 * both counts once. Each row carries its topic. With SINCE, a transcript file last written
 * before its day isn't read, nor a topic with none left (RISA-1618). The hub is read
 * first: HubDown or HubOld is thrown before any transcript is read. LIVE false (PROJECT isn't
 * MAIN's: the folders map by MAIN's config) reads the hub's rows alone.
 * @param {string} main @param {string} project
 * @param {{ topic?: string, since?: string, until?: string, env?: NodeJS.ProcessEnv,
 *   hub?: (op: string, args?: any) => any, live?: boolean }} [opts]
 */
export function collect(
  main,
  project,
  { topic, since, until, env = process.env, hub, live: readLive = true } = {},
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
  const live = topics.flatMap((t) => {
    const got = transcriptRows(main, t, env, { since, registry });
    malformed += got.malformed;
    files += got.files;
    return got.rows.filter((r) => inRange(r, { since, until })).map((r) => ({ ...r, topic: t }));
  });
  return { rows: /** @type {(Row & { topic: string })[]} */ (mergeRows(stored, live)), malformed, files };
}

/**
 * The topics of MAIN's ledger files (.loops/.cost/<topic>.json) PROJECT has no hub rows
 * for (costTopics): the ones `risa cost import` hasn't put there yet. No ledger files, no
 * hub call.
 * @param {string} main @param {string} project
 * @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} [opts]
 */
export function notImported(main, project, { env = process.env, hub } = {}) {
  const files = list(ledgerDir(main)).flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
  if (!files.length) return [];
  const have = new Set(costTopics(project, { env: hubEnv(env), hub }));
  return files.filter((t) => !have.has(t));
}

/**
 * ROWS summed per UTC day, the days in order and the undated last (day null).
 * @param {Row[]} rows
 */
export function byDay(rows) {
  /** @type {Map<string | null, Row[]>} */
  const days = new Map();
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
export const hubConfigured = (env = process.env) => !!hubEnv(env)[HUB_VAR];

/**
 * Puts TOPIC's transcript rows on the hub as PROJECT's, each with its subagent mark (a
 * message put again replaces its row; one with no time keeps the stored time; a hub below
 * cost-kinds drops the mark); the row count. Writes no file.
 * Throws HubDown or HubOld from the put.
 * @param {string} main @param {string} project @param {string} topic
 * @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} [opts]
 */
export function writeLedger(main, project, topic, { env = process.env, hub } = {}) {
  const { rows } = transcriptRows(main, topic, env);
  putCostRows(project, topic, rows, { env: hubEnv(env), hub });
  return rows.length;
}

/**
 * Checks the hub serves PROJECT's cost rows (one cost.topics call): throws HubDown or
 * HubOld when it can't.
 * @param {string} project @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} [opts]
 */
export function checkHub(project, { env = process.env, hub } = {}) {
  costTopics(project, { env: hubEnv(env), hub });
}

/**
 * Puts each ledger file in MAIN (.loops/.cost/<topic>.json) on the hub as PROJECT's
 * rows for its topic: each row dated (and given its 1-hour write part) from the
 * topic's transcripts still on disk, by message id, else undated (the hub keeps a
 * time it already has). Reads the files, never writes them. Per topic in name order:
 * { topic, rows, dated }. Throws HubDown or HubOld from a put (on a down hub the first,
 * so nothing is put).
 * @param {string} main @param {string} project
 * @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} [opts]
 */
export function importLedgers(main, project, { env = process.env, hub } = {}) {
  const kinds = branchKinds();
  const topics = list(ledgerDir(main)).flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
  const registry = registryOnce(main);
  return topics.map((topic) => {
    const planTopic = isTopic(main, `plan-${topic}`, kinds, registry);
    /** @type {Map<string, Row>} */
    const seen = new Map();
    for (const { folder, worktree } of topicFolders(main, topic, claudeProjectDirs(env), kinds, planTopic))
      for (const p of readFolder(folder, worktree)) for (const r of p.rows) seen.set(r.id, r);
    let dated = 0;
    const rows = readLedger(main, topic).map((/** @type {Row} */ r) => {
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
export const hubDownLine = (/** @type {unknown} */ e, done = "nothing was done") =>
  `cost: the hub is ${/** @type {any} */ (e)?.name === "HubOld" ? "too old" : "down"}, and ${done}: the cost rows are kept on it (${e instanceof Error ? e.message : String(e)})`;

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

const hubFault = (/** @type {unknown} */ e) => ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name);

const mainCheckout = (env = process.env) =>
  env.RISA_MAIN ||
  execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

const USAGE =
  "usage: cost.mjs report [<topic>] [--since <date>] [--until <date>] | [--day <date>] [--by-day] [--json] [--ci] [--ceilings] | cost.mjs report [...] --project <name> | --all | cost.mjs report --items [--since <date>] [--until <date>] [--json] | cost.mjs report import | cost.mjs ledger <topic> | cost.mjs ledger --standing [--backfill] | cost.mjs hub-check";

const NO_HUB = "risa cost needs a hub (hub.url)";

const usage = (/** @type {string} */ why = "") => {
  if (why) console.error(`cost: ${why}`);
  console.error(USAGE);
  process.exit(2);
};

/** ARGV after the command: its flags and the words left. */
function parseArgs(/** @type {string[]} */ argv) {
  const flags = {
    json: false,
    ci: false,
    byDay: false,
    items: false,
    ceilings: false,
    /** @type {string | undefined} */ since: undefined,
    /** @type {string | undefined} */ until: undefined,
    /** @type {string | undefined} */ day: undefined,
    /** @type {string | undefined} */ project: undefined,
    all: false,
  };
  /** @type {string[]} */
  const words = [];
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
      flags[/** @type {"since" | "until" | "day"} */ (a.slice(2))] = v;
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
 * @param {{ model: string }[]} rows
 */
export function unpricedLine(rows) {
  const ids = unpricedModels(/** @type {any} */ (rows));
  return ids.length
    ? `cost: unpriced model ids: ${ids.join(", ")} (add them to loops/cost/token-price.ts)`
    : "";
}

/**
 * The checkout of the project named PROJECT on this machine: the machine config's repo
 * whose project config names it, else null (none does, or no machine config loads).
 * @param {string} project @param {NodeJS.ProcessEnv} [env] @returns {string | null}
 */
export function checkoutOf(project, env = process.env) {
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
 * @param {ReturnType<typeof parseArgs>["flags"]} f @param {string} current @param {NodeJS.ProcessEnv} env
 */
function itemsElsewhere(f, current, env) {
  if (!f.items || !(f.all || (f.project && f.project !== current))) return "";
  const where = f.project ? (checkoutOf(f.project, env) ?? "its checkout") : "each project's checkout";
  return `cost: --items reads this checkout's project only; run it in ${where}`;
}

/**
 * The report (printReport), then the unpriced line on stderr and exit 1 when its rows
 * have a model id the price table lacks. OPTS inject the env and the hub call (tests).
 * @param {string} mainDir @param {string | undefined} topic
 * @param {ReturnType<typeof parseArgs>["flags"]} f
 * @param {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any, sizes?: Sizes }} [opts]
 */
export function report(mainDir, topic, f, opts = {}) {
  const env = opts.env ?? process.env;
  const current = loadConfigOrExit("cost", { env }).config.name;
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

/** FILE's text; "" when it is missing or unreadable. @param {string} file */
const readOrEmpty = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/**
 * One project's report body: by topic or by day (or --items, this project's only), as
 * printed lines and the JSON body.
 * @param {string} mainDir @param {string | undefined} topic
 * @param {ReturnType<typeof parseArgs>["flags"]} f
 * @param {ReturnType<typeof collect>} got
 * @returns {{ lines: string[], json: object }}
 */
function reportBody(mainDir, topic, f, { rows, malformed, files }) {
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
      hours: laneHours(rows, { kinds }),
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
    const label = (/** @type {string | null} */ d) => `${topic ? `${topic} ` : ""}${d ?? "undated"}`;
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
  /** @type {Map<string, Row[]>} */
  const byTopic = new Map();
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
 * @param {string} mainDir @param {string | undefined} topic
 * @param {ReturnType<typeof parseArgs>["flags"]} f @param {string} current
 * @param {{ env: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any, sizes?: Sizes }} opts
 */
function printReport(mainDir, topic, f, current, { env, hub, sizes: measures }) {
  if (!hubConfigured(env)) {
    console.error(NO_HUB);
    process.exit(1);
  }
  const range = { since: f.since, until: f.until };
  /** @type {{ project: string, live: boolean, got: ReturnType<typeof collect> }[]} */
  let reports;
  let missing;
  try {
    const projects = f.all ? costProjects({ env: hubEnv(env), hub }) : [f.project ?? current];
    reports = projects.map((project) => {
      const live = project === current;
      return { project, live, got: collect(mainDir, project, { topic, ...range, env, hub, live }) };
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
  const hubOnly = (/** @type {string} */ project) => `cost: ${project}: hub rows only`;
  if (f.json) {
    const bodies = reports.map((r) => ({
      ...(f.project || f.all ? { project: r.project, hubOnly: !r.live } : {}),
      ...reportBody(mainDir, topic, f, r.got).json,
    }));
    const body = f.all ? { projects: bodies } : bodies[0];
    const extra = sizes ? { ceilings: sizes } : {};
    console.log(JSON.stringify({ ...range, ...body, notImported: missing, ...extra }, null, 2));
    return rows;
  }
  const lines = reports.flatMap((r) => [
    ...(f.all ? [`== ${r.project} ==`] : []),
    ...(r.live ? [] : [hubOnly(r.project)]),
    ...reportBody(mainDir, topic, f, r.got).lines,
  ]);
  if (f.all && !reports.length) lines.push("cost: no projects with cost rows on the hub");
  if (missing.length) lines.push(`not in the hub yet: ${missing.join(", ")} (risa cost import)`);
  if (sizes && measures) lines.push(...measures.formatCeilings(sizes));
  console.log(lines.join("\n"));
  return rows;
}

/** The standing sweep: quiet unless it put rows, a fresh run held the lock, or the hub failed it. */
function standing(/** @type {string} */ mainDir, backfill = false) {
  if (backfill) {
    const got = backfillNamed(mainDir);
    if (got.status === "running") {
      console.error("cost: a standing sweep is running and held its lock; rerun the backfill once it ends");
      process.exit(1);
    }
    console.log(`cost: tagged ${got.tagged} of ${got.found} named backlog transcripts`);
  }
  if (!hubConfigured()) return;
  const project = loadConfigOrExit("cost").config.name;
  let got;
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
  if (!["report", "ledger", "hub-check"].includes(cmd)) usage();
  const { flags, words, report: reportOnly } = parseArgs(rest);
  if (words.length > 1 || (cmd !== "report" && (reportOnly || flags.json || flags.ci))) usage();
  if (cmd === "hub-check") {
    if (words.length) usage();
    if (!hubConfigured()) process.exit(3);
    try {
      checkHub(loadConfigOrExit("cost").config.name);
    } catch (e) {
      if (!hubFault(e)) throw e;
      console.error(hubDownLine(e, "nothing was removed"));
      process.exit(1);
    }
    return;
  }
  const mainDir = mainCheckout();
  const [topic] = words;
  if (cmd === "report" && topic === "import") {
    if (rest.length > 1) usage();
    if (!hubConfigured()) {
      console.error(NO_HUB);
      process.exit(1);
    }
    projectDirsOrExit();
    const project = loadConfigOrExit("cost").config.name;
    let counts;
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
    const project = loadConfigOrExit("cost").config.name;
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
  return import("./cost/ceilings.ts").then((sizes) => report(mainDir, topic, flags, { sizes }));
}

if (isMain(import.meta.url)) main();
