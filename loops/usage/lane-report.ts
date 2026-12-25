// What each lane built and how long it sat idle over a span of hours (RISA-5241), for
// `risa cost --lanes`: the opening of a night or morning report.
//
//   - landedBetween(repo, trunk, { from, to, ids }): the distinct backlog ids in the subjects of
//     the trunk's first-parent history (any Conventional Commits type: a rebuilt area lands as
//     refactor; never a release's own `chore(release)` commits) whose newest such commit (the
//     committer's time) is in [from, to] (ms). [{ id, at }] by time.
//   - laneReport({ rows, landed, itemTopic, unlanded, open, isHotfix, from, to, gapMinutes }):
//     pure. A line per lane that worked in the span, is open at its end (OPEN, the caller's:
//     this module knows no worktree or session), landed an item in it or has unlanded commits
//     from it (UNLANDED, the caller's count per lane). Per lane:
//       items     the ids landed in the span whose item's topic is the lane (so a hotfix's
//                 landing counts for its item's topic); an item with no topic is under "".
//       unlanded  the caller's count.
//       worked    lane-hours.ts's working runs (messages up to the gap apart), clipped to the span.
//       span      a closed lane's: from its first message to its last, so it counts no idle time
//                 after that: nothing here knows when it closed. An open lane's: from its
//                 worktree's making (OPEN's time) to the span's end, and before that its earlier
//                 life, from its first message to the end of its last run begun before the making
//                 (RISA-5285): a topic whose worktree was removed and made again wasn't idle in
//                 between. All clipped to the span asked for.
//       idle      span less worked.
//     Lanes by idle time, longest first, then by name; and the totals.
//   - formatLanes(report): a header line, then a line per lane.
//   - lanesBody(rows, facts, { from, to }): both, as the cost front prints them.
// The door loads this module on a call: the hub's child, which loads the door, never needs it.
import { execFileSync } from "node:child_process";

import { workingIntervals } from "./lane-hours.ts";
import type { IsHotfix, LaneRow } from "./lane-hours.ts";

export type LandedAt = { id: string; at: number };
/** How the backlog's ids are found in a subject and written (config's backlogIds, handed in). */
export type Ids = { lookupPattern: string; normalize: (id: string) => string };
export type LaneLine = {
  lane: string;
  open: boolean;
  items: string[];
  unlanded: number;
  workedMs: number;
  spanMs: number;
  idleMs: number;
};
export type LaneReport = ReturnType<typeof laneReport>;
/** What the lanes' report needs that no row says. */
export type LanesFacts = {
  landed: LandedAt[];
  itemTopic: Record<string, string>;
  unlanded: Record<string, number>;
  /** each open lane → when its worktree was made (ms) */
  open: Record<string, number>;
  isHotfix: IsHotfix;
};

/** A landing's subject: any Conventional Commits type, but a release's own commits. */
const LANDING = /^[a-z]+(?:\([^)]*\))?!?:/;
const RELEASE = /^chore\(release\)/;

export function landedBetween(
  repo: string,
  trunk: string,
  { from, to, ids }: { from: number; to: number; ids: Ids },
): LandedAt[] {
  const find = new RegExp(ids.lookupPattern, "gi");
  const out = execFileSync("git", ["-C", repo, "log", "--first-parent", "--format=%cI%x09%s", trunk, "--"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  // id → its newest landing commit's time (the log is newest first)
  const last = new Map<string, number>();
  for (const line of out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const subject = line.slice(tab + 1);
    if (!LANDING.test(subject) || RELEASE.test(subject)) continue;
    const at = Date.parse(line.slice(0, tab));
    for (const m of subject.matchAll(find)) {
      const id = ids.normalize(m[0]);
      if (!last.has(id)) last.set(id, at);
    }
  }
  return [...last]
    .filter(([, at]) => at >= from && at <= to)
    .map(([id, at]) => ({ id, at }))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

export function laneReport({
  rows,
  landed,
  itemTopic,
  unlanded,
  open,
  isHotfix,
  from,
  to,
  gapMinutes = 5,
}: LanesFacts & { rows: LaneRow[]; from: number; to: number; gapMinutes?: number }) {
  const isOpen = new Set(Object.keys(open));
  const runs = new Map<string, { start: number; end: number }[]>();
  for (const r of workingIntervals(rows, { isHotfix, gapMinutes }))
    runs.set(r.lane, [...(runs.get(r.lane) ?? []), r]);
  const items = new Map<string, string[]>();
  for (const l of landed) {
    if (l.at < from || l.at > to) continue;
    const lane = itemTopic[l.id] ?? "";
    items.set(lane, [...(items.get(lane) ?? []), l.id]);
  }
  const names = new Set<string>([...isOpen, ...items.keys()]);
  for (const [lane, n] of Object.entries(unlanded)) if (n > 0) names.add(lane);
  for (const [lane, list] of runs) if (list.some((r) => r.end >= from && r.start <= to)) names.add(lane);

  const lanes: LaneLine[] = [...names].map((lane) => {
    const list = runs.get(lane) ?? [];
    const inSpan = list.filter((r) => r.end >= from && r.start <= to);
    const workedMs = inSpan.reduce((n, r) => n + Math.min(r.end, to) - Math.max(r.start, from), 0);
    const first = list.length ? Math.min(...list.map((r) => r.start)) : null;
    const lastIn = inSpan.length ? Math.min(to, Math.max(...inSpan.map((r) => r.end))) : null;
    const nowOpen = isOpen.has(lane);
    const between = (start: number, end: number) => Math.max(0, Math.min(end, to) - Math.max(start, from));
    let spanMs = first === null || lastIn === null ? 0 : between(first, lastIn);
    if (nowOpen) {
      // Its worktree's life, and what it lived before the making; the hours between are no lane's.
      const made = open[lane] ?? from;
      const before = list.filter((r) => r.start < made);
      const left = Math.max(...before.map((r) => r.end));
      spanMs = before.length
        ? between(first as number, left) + between(Math.max(made, left), to)
        : between(made, to);
    }
    return {
      lane,
      open: nowOpen,
      items: (items.get(lane) ?? []).sort(),
      unlanded: unlanded[lane] ?? 0,
      workedMs,
      spanMs,
      idleMs: Math.max(0, spanMs - workedMs),
    };
  });
  lanes.sort((a, b) => b.idleMs - a.idleMs || (a.lane < b.lane ? -1 : a.lane > b.lane ? 1 : 0));
  const sum = (k: "workedMs" | "idleMs" | "unlanded") => lanes.reduce((n, l) => n + l[k], 0);
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    lanes,
    total: {
      items: lanes.reduce((n, l) => n + l.items.length, 0),
      unlanded: sum("unlanded"),
      workedMs: sum("workedMs"),
      idleMs: sum("idleMs"),
    },
  };
}

/** MS as `3h 05m`, or `12m` under an hour. */
const span = (ms: number) => {
  const min = Math.round(ms / 60e3);
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`;
};

const built = (l: { items: string[]; unlanded: number }) => {
  const parts = [];
  if (l.items.length) parts.push(`landed ${l.items.join(", ")}`);
  if (l.unlanded) parts.push(`${l.unlanded} commit${l.unlanded === 1 ? "" : "s"} not landed yet`);
  return parts.length ? parts.join("; ") : "built nothing";
};

export function formatLanes(r: LaneReport): string[] {
  const hours = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 360e3) / 10;
  const head = `lanes, the last ${hours} h (to ${r.to.slice(0, 16)}Z): ${r.total.items} item${r.total.items === 1 ? "" : "s"} landed, worked ${span(r.total.workedMs)}, idle ${span(r.total.idleMs)}`;
  if (!r.lanes.length) return [head, "  no lane was open or worked"];
  return [
    head,
    ...r.lanes.map(
      (l) =>
        `  ${l.lane || "(no topic)"}${l.open ? "" : " (closed)"}: ${built(l)}; worked ${span(l.workedMs)}, idle ${span(l.idleMs)}`,
    ),
  ];
}

/** The lanes' report over ROWS between FROM and TO (ms), as the cost front prints it: its lines and its JSON. */
export function lanesBody(
  rows: LaneRow[],
  facts: LanesFacts,
  { from, to }: { from: number; to: number },
): { lines: string[]; json: object } {
  const report = laneReport({ rows, ...facts, from, to });
  return { lines: formatLanes(report), json: report };
}
