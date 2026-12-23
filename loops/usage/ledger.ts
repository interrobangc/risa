// The ledger: a topic's rows kept on the hub after its logs are gone (hub-cost.ts holds the operations,
// under the project's name, by message id), and a project's rows for a report, the hub's merged with the
// live logs'. The old ledger files, .loops/.cost/<topic>.json, are read only by importLedgers, which puts
// them on the hub, and notImported; nothing writes them any more.
//
// The hub is RISA_HUB_URL, else the machine config's hub.url (live-backend.ts hubEnv); with neither, no
// hub is configured (the git-only mode), which isn't a down hub.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { HUB_VAR } from "../config/machine.ts";
import { hubEnv } from "../store/live-backend.ts";
import { findTopics, logRoots, readFiles, splitFolder, topicFolders, transcriptRows } from "./collect.ts";
import type { SessionFacts } from "./collect.ts";
import { costRows, costTopics, putCostRows } from "./hub-cost.ts";
import type { CostOpts, HubFn } from "./hub-cost.ts";
import { inRange, mergeRows } from "./rows.ts";
import type { Row } from "./rows.ts";

/**
 * Whether ENV configures a hub: RISA_HUB_URL, else the machine config's hub.url
 * (hubEnv). With neither (the git-only mode) the ledger isn't recorded.
 */
export const hubConfigured = (env: NodeJS.ProcessEnv = process.env) => !!hubEnv(env)[HUB_VAR];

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
 * The line a command fails with when the hub can't serve the cost rows (E, a HubDown or
 * HubOld): DONE says what didn't happen ("nothing was imported").
 */
export const hubDownLine = (e: unknown, done = "nothing was done") =>
  `cost: the hub is ${(e as any)?.name === "HubOld" ? "too old" : "down"}, and ${done}: the cost rows are kept on it (${e instanceof Error ? e.message : String(e)})`;

/** Whether E is the hub not serving the cost rows: down, or too old. */
export const hubFault = (e: unknown) => ["HubDown", "HubOld"].includes((e as any)?.name);

const readJson = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // fallback: no ledger file, or one that is not JSON, is no ledger
    return null;
  }
};
const list = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch {
    // fallback: no folder is no ledger files
    return [];
  }
};
/** Where MAIN's old ledger files are. */
export const ledgerDir = (main: string) => join(main, ".loops/.cost");
export const ledgerPath = (main: string, topic: string) => join(ledgerDir(main), `${topic}.json`);

/** The ledger's rows for TOPIC, [] when there is none or it can't be read. */
export function readLedger(main: string, topic: string) {
  const rows = readJson(ledgerPath(main, topic))?.rows;
  return Array.isArray(rows) ? rows : [];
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
export function projectRows(
  main: string,
  project: string,
  {
    topic,
    since,
    until,
    env = process.env,
    hub,
    live: readLive = true,
    ...facts
  }: SessionFacts & {
    topic?: string;
    since?: string;
    until?: string;
    env?: NodeJS.ProcessEnv;
    hub?: HubFn;
    live?: boolean;
  },
) {
  const stored = costRows(project, { topic, since, until }, { env: hubEnv(env), hub });
  let malformed = 0;
  let files = 0;
  const topics = !readLive ? [] : topic ? [topic] : findTopics(main, logRoots(env), branchKinds(), since);
  const misplaced = new Map<string, Set<string>>();
  const live = topics.flatMap((t) => {
    const got = transcriptRows(main, t, { env, since, ...facts });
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
 * Puts TOPIC's transcript rows on the hub as PROJECT's, each with its subagent mark (a
 * message put again replaces its row; one with no time keeps the stored time; a hub below
 * cost-kinds drops the mark); the row count. Writes no file.
 * Throws HubDown or HubOld from the put.
 */
export function writeLedger(
  main: string,
  project: string,
  topic: string,
  { env = process.env, hub, ...facts }: SessionFacts & CostOpts,
) {
  const { rows } = transcriptRows(main, topic, { env, ...facts });
  putCostRows(project, topic, rows, { env: hubEnv(env), hub });
  return rows.length;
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
  { env = process.env, hub, isTopic }: Pick<SessionFacts, "isTopic"> & CostOpts,
) {
  const kinds = branchKinds();
  const topics = list(ledgerDir(main)).flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
  return topics.map((topic) => {
    const planTopic = isTopic(`plan-${topic}`);
    const seen = new Map<string, Row>();
    for (const f of topicFolders(main, topic, logRoots(env), kinds, planTopic))
      for (const p of readFiles(splitFolder(f, topic, { kinds }).own, f.cli, f.worktree))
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
