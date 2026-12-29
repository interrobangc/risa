// The release records (chore-automation, US 8): one hub record per shipped release, so every
// machine's dispatcher knows what each release carries (pin bumps, holds that lift when an
// item ships), whichever machine ran the ship.
//
//   { project, version, commit, items: ["RISA-n", …], at, safe? }   kind `releases`, key <project>@<version>
//
// `safe: { at, by }` (risa-upgrade, RISA-1671) is R's backlog's word that the release runs
// clean: only a safe release is a project's pin-bump target. It is set by markSafe
// (`risa release safe`) and kept by putRelease, so re-running the ship's record phase never
// drops it.
//
// The records live only on the hub (loops/store/hub-kinds.ts): a down hub throws HubDown.
//
//   itemsBetween(prevTag, tag, { git, ids })  the backlog ids in the commit subjects of
//                         prevTag..tag (no prevTag: the whole history to TAG), oldest first,
//                         once each; a former-prefix id (B-772) read as its own (RISA-772); one
//                         whose last naming is a revert is left out (RISA-5673)
//   workBetween(prevTag, tag, { git, ids })   those ids, each with its landing; the ids taken out;
//                         and the commits whose work is in TAG: none a merge brought nothing of,
//                         none reverted, none the backlog tool's own bookkeeping
//   putRelease(release, opts) / listReleases(opts)   the hub record, written (an existing
//                         record's `safe` kept) and listed
//   markSafe({ project, version, by, at }, opts)   re-puts that record with `safe`; throws
//                         when the hub has no record of it
//   releaseCarrying(id, releases)   the lowest-versioned release carrying ID, or null
//   notices(release, items)   [{ project, ids }]: each project named by the `notify` field of
//                         an item the release carries, once, with those items' ids
//
// releaseCarrying and notices are pure; `git` (args → stdout) and the hub call are injected in tests.
import { execFileSync } from "node:child_process";
import { backlogIds } from "../config/config.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { compareVersions } from "../shared/versions.ts";

/** The hub record kind. */
export const RELEASES_KIND = "releases";

export type SafeMark = { at: string; by: string };
export type Release = {
  project: string;
  version: string;
  commit: string;
  items: string[];
  at?: string;
  safe?: SafeMark;
};
type HubKindOpts = import("../store/hub-kinds.ts").HubKindOpts;

/** The default git: ARGS run in the current folder, stdout returned. */
const runGit = (args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] });

/**
 * Whether SUBJECT takes back what it names: `revert(…): …`, or git's `Revert "…"` of what doesn't; git's `Revert` of
 * a revert, and its `Reapply "…"`, put it back.
 */
function takesBack(subject: string): boolean {
  let rest = subject;
  let back = false;
  for (let m = rest.match(/^(Revert|Reapply) "/); m; m = rest.match(/^(Revert|Reapply) "/)) {
    if (m[1] === "Revert") back = !back;
    rest = rest.slice(m[0].length);
  }
  return /^revert(\([^)]*\))?!?:/i.test(rest) ? !back : back;
}

type Commit = {
  id: string;
  /** when it was committed (ms) */
  when: number;
  tree: string;
  parents: string[];
  subject: string;
  /** the full ids its message says it reverts */
  reverts: string[];
  /** the backlog tool's own: it names an item it writes of, none it carries */
  bookkeeping: boolean;
};

/** The commits of RANGE, oldest first, and the tree of each and of the commits it starts from. */
function readRange(git: (args: string[]) => string, range: string) {
  const format = "%m%x1f%H%x1f%T%x1f%P%x1f%ct%x1f%s%x1f%b%x00";
  const log = git(["log", "--boundary", "--topo-order", "--reverse", `--format=${format}`, range, "--"]);
  const trees = new Map<string, string>();
  const commits: Commit[] = [];
  for (const entry of log.split("\0")) {
    const [mark = "", id = "", tree = "", parents = "", when = "", subject = "", body = ""] = entry
      .replace(/^\n/, "")
      .split("\x1f");
    if (!id) continue;
    trees.set(id, tree);
    if (mark === "-") continue;
    commits.push({
      ...{ id, tree, subject, when: Number(when) * 1000, parents: parents.split(" ").filter(Boolean) },
      reverts: [...body.matchAll(/^This reverts commit ([0-9a-f]{40})/gm)].map((m) => m[1] as string),
      bookkeeping: /^Backlog-Tool:/m.test(body),
    });
  }
  return { commits, trees };
}

/** The commits FROM reaches in BYID, itself too; past a commit, those NEXT names. Never past one in SEEN, which grows. */
function reach(
  from: string | undefined,
  byId: Map<string, Commit>,
  next = (c: Commit) => c.parents,
  seen = new Set<string>(),
): Set<string> {
  const todo = [from];
  for (let id = todo.pop(); id; id = todo.pop()) {
    const c = byId.get(id);
    if (!c || seen.has(id)) continue;
    seen.add(id);
    todo.push(...next(c));
  }
  return seen;
}

/** Of COMMITS (oldest first), those a later one that stands reverts by its id; of a merge, all it brought. */
function revertedOf(commits: Commit[], byId: Map<string, Commit>): Set<string> {
  const out = new Set<string>();
  for (const c of [...commits].reverse()) {
    if (out.has(c.id)) continue;
    for (const id of c.reverts) {
      out.add(id);
      const [first, second] = byId.get(id)?.parents ?? [];
      if (!second) continue;
      const before = reach(first, byId);
      for (const brought of reach(second, byId)) if (!before.has(brought)) out.add(brought);
    }
  }
  return out;
}

/** When each commit came onto the line TIP is the end of (ms): the time of the first commit on it that reaches it. */
function broughtAt(tip: string, byId: Map<string, Commit>): Map<string, number> {
  const line = [...reach(tip, byId, (c) => c.parents.slice(0, 1))].reverse();
  const at = new Map<string, number>();
  const seen = new Set<string>();
  for (const id of line)
    for (const brought of reach(id, byId, undefined, seen))
      if (!at.has(brought)) at.set(brought, byId.get(id)?.when as number);
  return at;
}

/** An id named: when its newest naming came onto the trunk (ms), and whether a landing, a merge there, names it. */
export type Named = { at: number; landing: boolean };

/**
 * What the commits after PREVTAG up to TAG (no PREVTAG: every commit up to TAG) carry: the backlog ids their subjects
 * name (NAMED, oldest first, former-prefix ids read as current ones); the ids a revert TOOK out, until a later commit
 * names them again; and the COMMITS whose work is in TAG. A merge that changed nothing of its first parent brought
 * none of the other's: a branch kept its work for later so (RISA-5646, RISA-5673). What its own subject names stays:
 * the trunk may have had the same change already.
 */
export function workBetween(
  prevTag: string | null | undefined,
  tag: string,
  {
    git = runGit,
    ids = backlogIds(),
  }: { git?: (args: string[]) => string; ids?: ReturnType<typeof backlogIds> } = {},
): { named: Map<string, Named>; took: Set<string>; commits: string[] } {
  const { commits: read, trees } = readRange(git, prevTag ? `${prevTag}..${tag}` : tag);
  const byId = new Map(read.map((c) => [c.id, c]));
  const tip = git(["rev-parse", `${tag}^{commit}`]).trim();
  const broughtNothing = (c: Commit) => c.parents.length > 1 && trees.get(c.parents[0] as string) === c.tree;
  const inTag = reach(tip, byId, (c) => (broughtNothing(c) ? c.parents.slice(0, 1) : c.parents));
  const carried = read.filter((c) => inTag.has(c.id));
  const reverted = revertedOf(carried, byId);
  const commits = carried.filter((c) => !reverted.has(c.id) && !c.bookkeeping);
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  const at = broughtAt(tip, byId);
  const line = reach(tip, byId, (c) => c.parents.slice(0, 1));
  const named = new Map<string, Named>();
  const took = new Set<string>();
  for (const c of commits) {
    const back = takesBack(c.subject);
    const landing = c.parents.length > 1 && line.has(c.id) && !broughtNothing(c);
    for (const m of c.subject.matchAll(find)) {
      const id = ids.normalize(m[0]);
      if (back) {
        named.delete(id);
        took.add(id);
      } else {
        const before = named.get(id);
        const when = at.get(c.id) as number;
        named.set(id, {
          at: Math.max(when, before?.at ?? 0),
          landing: landing || (before?.landing ?? false),
        });
        took.delete(id);
      }
    }
  }
  return { named, took, commits: commits.map((c) => c.id) };
}

/** workBetween's ids. */
export const itemsBetween = (...args: Parameters<typeof workBetween>): string[] => [
  ...workBetween(...args).named.keys(),
];

/** A release's hub key. */
export const releaseKey = (r: { project: string; version: string }) => `${r.project}@${r.version}`;

/**
 * Write RELEASE's hub record (kind `releases`, key <project>@<version>), keeping the `safe`
 * mark of the record it replaces: it lists the records first. Throws HubDown.
 */
export function putRelease({
  project,
  version,
  commit,
  items,
  at,
  safe: _safe,
  ...opts
}: Release & HubKindOpts) {
  const when = at ?? new Date(opts.now ?? Date.now()).toISOString();
  const prior = findRelease(project, version, listReleases(opts));
  const record: Release = { project, version, commit, items: [...items], at: when };
  if (prior?.safe) record.safe = prior.safe;
  return putHubRecord({ kind: RELEASES_KIND, key: releaseKey(record), record, at: when, ...opts });
}

/**
 * Every release record on the hub. Throws HubDown.
 */
export const listReleases = (opts: HubKindOpts = {}): Release[] =>
  listHubRecords({ kind: RELEASES_KIND, ...opts }).map((row) => row.record as Release);

/** PROJECT's release VERSION among RELEASES, or null. */
const findRelease = (project: string, version: string, releases: Release[]) =>
  releases.find((r) => r.project === project && r.version === version) ?? null;

/**
 * Mark PROJECT's release VERSION safe: its whole hub record re-put (the hub's put replaces
 * it) with `safe: { at, by }`. Throws when the hub has no record of it, HubDown when down.
 * Returns the record written.
 */
export function markSafe({
  project,
  version,
  by,
  at,
  ...opts
}: { project: string; version: string; by: string; at?: string } & HubKindOpts): Release {
  const found = findRelease(project, version, listReleases(opts));
  if (!found) throw new Error(`no release record for ${project}@${version}`);
  const when = at ?? new Date(opts.now ?? Date.now()).toISOString();
  const record = { ...found, safe: { at: when, by } };
  putHubRecord({ kind: RELEASES_KIND, key: releaseKey(record), record, at: when, ...opts });
  return record;
}

/** Whether R has its safe mark. */
export const isSafe = (r: Release): boolean => Boolean(r.safe);

/** Whether A's version is below B's. */
const below = (a: Release, b: Release) => compareVersions(a.version, b.version) < 0;

/**
 * The lowest-versioned release whose items name ID, or null.
 */
export function releaseCarrying(id: string, releases: Release[]): Release | null {
  const want = id.toUpperCase();
  let found: Release | null = null;
  for (const r of releases)
    if ((r.items ?? []).some((i) => i.toUpperCase() === want) && (!found || below(r, found))) found = r;
  return found;
}

/**
 * Who to tell about RELEASE: for each item it carries with a `notify` field (project names,
 * comma-separated), each named project once, in first-named order, with those items' ids.
 */
export function notices(
  release: Release,
  items: { id: string; notify?: string }[],
): { project: string; ids: string[] }[] {
  const carried = new Set((release.items ?? []).map((i) => i.toUpperCase()));
  const told = new Map<string, string[]>();
  for (const item of items) {
    if (!item.notify || !carried.has(item.id.toUpperCase())) continue;
    for (const project of item.notify.split(",").map((p) => p.trim())) {
      if (!project) continue;
      const ids = told.get(project) ?? [];
      if (!ids.includes(item.id)) ids.push(item.id);
      told.set(project, ids);
    }
  }
  return [...told].map(([project, ids]) => ({ project, ids }));
}
