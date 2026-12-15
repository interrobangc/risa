#!/usr/bin/env node
// Checkpoints due: the held follow-on rows of the PRD registry whose topic is
// finished, so the backlog session sends each its checkpoint (`risa doc backlog
// "Follow-on topics"`).
//
//   - CHECKPOINT_MARKER: the words a follow-on row's hold reason carries (registry.ts's).
//   - dueCheckpoints(rows, archived, { followed }): the held rows (the `backlog prd
//     list --json` shape) whose reason carries the marker and whose every `after`
//     topic is done or archived (`archived`, the archived topics' names); with
//     `followed`, only those whose `after` names that topic. Pure.
//   - dueLine(row): its line; a row with no open or blocked item says so loudly (RISA-2333:
//     the card's later parts were never filed), so the checkpoint isn't sent empty.
//
//   node checkpoint-due.ts [--followed <topic>]
//     reads the registry in the current checkout (`backlog prd list --json`; each held
//     follow-on's stored `after` and the archived topics in it with `prd show <topic>
//     --json`, since list drops an archived topic from an `after`) and prints `checkpoint due: <row> (follows <after>)` per due row;
//     nothing when none is due. Exit 2 when the registry can't be read.
//
// landing/land.sh's mark_topic_done runs it with --followed when it marks a topic done, and
// messages its lines to the backlog session; catch-up runs it bare for any missed.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { CHECKPOINT_MARKER } from "../../backlog/registry-checks.ts";
import { isMain } from "../shared/is-main.mjs";

export { CHECKPOINT_MARKER };

export type Row = {
  topic: string;
  flags: string[];
  held?: { date: string; why: string };
  after: string[];
  state?: string;
  /** `prd list --json`'s counts: its triaged and in-progress items, and its blocked ones. */
  open?: number;
  blocked?: number;
};

/** Whether R is a held follow-on: its hold reason carries the marker. */
export const isFollowOn = (r: Row) =>
  r.flags.includes("hold") && (r.held?.why ?? "").includes(CHECKPOINT_MARKER);

const isDone = (r: Row) => r.state === "done" || r.flags.includes("done");

/** The held follow-on rows now due their checkpoint; ARCHIVED, the archived topics' names. */
export function dueCheckpoints(
  rows: Row[],
  archived: string[],
  { followed }: { followed?: string } = {},
): Row[] {
  const done = new Set([...rows.filter(isDone).map((r) => r.topic), ...archived]);
  return rows.filter(
    (r) =>
      isFollowOn(r) &&
      r.after.length > 0 &&
      r.after.every((t) => done.has(t)) &&
      (followed === undefined || r.after.includes(followed)),
  );
}

/** Whether R has no item to build: no open or blocked one (counts missing read as some). */
const empty = (r: Row) => r.open !== undefined && (r.open ?? 0) + (r.blocked ?? 0) === 0;

/** The line printed for a due row; an empty one says so, naming what to file first. */
export const dueLine = (r: Row) =>
  `checkpoint due: ${r.topic} (follows ${r.after.join(", ")})` +
  (empty(r)
    ? ` — NO ITEMS: file the parts it follows up (the card's "Later, if you want it") into ${r.topic} before its checkpoint; lifting its hold is refused until then`
    : "");

const BACKLOG = join(import.meta.dirname, "../../backlog/backlog.mjs");
const backlog = (args: string[]) =>
  spawnSync(process.execPath, [BACKLOG, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--followed");
  const followed = at >= 0 ? args[at + 1] : undefined;
  if ((at >= 0 && !followed) || args.length !== (at >= 0 ? 2 : 0)) {
    console.error("usage: checkpoint-due.ts [--followed <topic>]");
    process.exit(2);
  }
  const listed = backlog(["prd", "list", "--json"]);
  let rows!: Row[];
  try {
    if (listed.status !== 0) throw new Error();
    rows = JSON.parse(listed.stdout);
  } catch {
    console.error(`checkpoint-due: couldn't read the registry: ${(listed.stderr ?? "").trim() || "no JSON"}`);
    process.exit(2);
  }
  const show = (topic: string): (Row & { archived?: boolean }) | null => {
    const r = backlog(["prd", "show", topic, "--json"]);
    try {
      return r.status === 0 ? JSON.parse(r.stdout) : null;
    } catch (e) {
      console.error(`checkpoint-due: couldn't parse prd show ${topic}: ${(e as Error).message}`);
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
