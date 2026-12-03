#!/usr/bin/env node
// Checkpoints due: the held follow-on rows of the PRD registry whose topic is
// finished, so the backlog session sends each its checkpoint (`risa doc backlog
// "Follow-on topics"`).
//
//   - CHECKPOINT_MARKER: the words a follow-on row's hold reason carries.
//   - dueCheckpoints(rows, archived, { followed }): the held rows (the `backlog prd
//     list --json` shape) whose reason carries the marker and whose every `after`
//     topic is done or archived (`archived`, the archived topics' names); with
//     `followed`, only those whose `after` names that topic. Pure.
//
//   node checkpoint-due.mjs [--followed <topic>]
//     reads the registry in the current checkout (`backlog prd list --json`; each held
//     follow-on's stored `after` and the archived topics in it with `prd show <topic>
//     --json`, since list drops an archived topic from an `after`) and prints `checkpoint due: <row> (follows <after>)` per due row;
//     nothing when none is due. Exit 2 when the registry can't be read.
//
// land.sh's mark_topic_done runs it with --followed when it marks a topic done, and
// messages its lines to the backlog session; catch-up runs it bare for any missed.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";

/** The words a follow-on topic's hold reason carries (`risa doc backlog "Follow-on topics"`). */
export const CHECKPOINT_MARKER = "waits for the user's pick at its checkpoint";

/**
 * @typedef {{ topic: string, flags: string[], held?: { date: string, why: string }, after: string[], state?: string }} Row
 */

/** Whether R is a held follow-on: its hold reason carries the marker. @param {Row} r */
export const isFollowOn = (r) => r.flags.includes("hold") && (r.held?.why ?? "").includes(CHECKPOINT_MARKER);

/** @param {Row} r */
const isDone = (r) => r.state === "done" || r.flags.includes("done");

/**
 * The held follow-on rows now due their checkpoint.
 * @param {Row[]} rows @param {string[]} archived the archived topics' names
 * @param {{ followed?: string }} [opts]
 * @returns {Row[]}
 */
export function dueCheckpoints(rows, archived, { followed } = {}) {
  const done = new Set([...rows.filter(isDone).map((r) => r.topic), ...archived]);
  return rows.filter(
    (r) =>
      isFollowOn(r) &&
      r.after.length > 0 &&
      r.after.every((t) => done.has(t)) &&
      (followed === undefined || r.after.includes(followed)),
  );
}

/** The line printed for a due row. @param {Row} r */
export const dueLine = (r) => `checkpoint due: ${r.topic} (follows ${r.after.join(", ")})`;

const BACKLOG = join(import.meta.dirname, "../backlog/backlog.mjs");
/** @param {string[]} args */
const backlog = (args) =>
  spawnSync(process.execPath, [BACKLOG, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--followed");
  const followed = at >= 0 ? args[at + 1] : undefined;
  if ((at >= 0 && !followed) || args.length !== (at >= 0 ? 2 : 0)) {
    console.error("usage: checkpoint-due.mjs [--followed <topic>]");
    process.exit(2);
  }
  const listed = backlog(["prd", "list", "--json"]);
  /** @type {Row[]} */
  let rows;
  try {
    if (listed.status !== 0) throw new Error();
    rows = JSON.parse(listed.stdout);
  } catch {
    console.error(`checkpoint-due: couldn't read the registry: ${(listed.stderr ?? "").trim() || "no JSON"}`);
    process.exit(2);
  }
  /** @param {string} topic @returns {(Row & { archived?: boolean }) | null} */
  const show = (topic) => {
    const r = backlog(["prd", "show", topic, "--json"]);
    try {
      return r.status === 0 ? JSON.parse(r.stdout) : null;
    } catch {
      return null;
    }
  };
  // prd list drops an archived topic from a row's After (met, for the dispatcher):
  // a follow-on's stored After is prd show's, and its archived topics too.
  rows = rows.map((r) => (isFollowOn(r) ? { ...r, after: show(r.topic)?.after ?? r.after } : r));
  const known = new Set(rows.map((r) => r.topic));
  const missing = new Set(
    rows
      .filter(isFollowOn)
      .flatMap((r) => r.after)
      .filter((t) => !known.has(t)),
  );
  const archived = [...missing].filter((t) => show(t)?.archived === true);
  for (const r of dueCheckpoints(rows, archived, { followed })) console.log(dueLine(r));
}
