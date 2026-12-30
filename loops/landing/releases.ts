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
import { createRequire } from "node:module";
import { backlogIds } from "../config/config.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { compareVersions } from "../shared/versions.ts";
import { landedAs } from "./tag-rules.ts";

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

const require = createRequire(import.meta.url);
/** Backlog's door, loaded on a call: what loads this file for a release's record reads no backlog. */
const backlog = (): typeof import("../../backlog/door.ts") => require("../../backlog/door.ts");

/** The default git: ARGS run in the current folder, stdout returned. */
const runGit = (args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] });

/** The subject git's `Revert "…"` and `Reapply "…"` quote in SUBJECT, however deep, and whether they take it back. */
function unquoted(subject: string): { inner: string; back: boolean } {
  let inner = subject;
  let back = false;
  for (let m = inner.match(/^(Revert|Reapply) "/); m; m = inner.match(/^(Revert|Reapply) "/)) {
    if (m[1] === "Revert") back = !back;
    inner = inner.slice(m[0].length);
  }
  return { inner, back };
}

/**
 * Whether SUBJECT takes back what it names: `revert(…): …`, or git's `Revert "…"` of what doesn't; git's `Revert` of
 * a revert, and its `Reapply "…"`, put it back.
 */
function takesBack(subject: string): boolean {
  const { inner, back } = unquoted(subject);
  return /^revert(\([^)]*\))?!?:/i.test(inner) ? !back : back;
}

/** Whether a commit is the backlog tool's own, or git's revert or reapply of one, which may be of an older release's. */
function isBookkeeping(subject: string, message: string): boolean {
  const { inner } = unquoted(subject);
  return inner === subject ? backlog().isBacklogMessage(message) : inner.startsWith("chore(backlog): ");
}

type Commit = {
  id: string;
  /** when it was committed (ms) */
  when: number;
  tree: string;
  parents: string[];
  subject: string;
  message: string;
  /** the ids its message says it reverts, whole where it is one of these commits */
  reverts: string[];
  /** the backlog tool's own: it names an item it writes of, none it carries */
  bookkeeping: boolean;
};

/** The commits of RANGE, oldest first, and the tree of each and of the commits it starts from. */
function readRange(git: (args: string[]) => string, range: string) {
  const format = "%m%x1f%H%x1f%T%x1f%P%x1f%ct%x1f%s%x1f%B%x00";
  const log = git(["log", "--boundary", "--topo-order", "--reverse", `--format=${format}`, range, "--"]);
  const trees = new Map<string, string>();
  const commits: Commit[] = [];
  for (const entry of log.split("\0")) {
    const [mark = "", id = "", tree = "", parents = "", when = "", subject = "", message = ""] = entry
      .replace(/^\n/, "")
      .split("\x1f");
    if (!id) continue;
    trees.set(id, tree);
    if (mark === "-") continue;
    commits.push({
      ...{
        id,
        tree,
        subject,
        message,
        when: Number(when) * 1000,
        parents: parents.split(" ").filter(Boolean),
      },
      reverts: [...message.matchAll(/^This reverts commit ([0-9a-f]{7,40})\b/gm)].map((m) => m[1] as string),
      bookkeeping: isBookkeeping(subject, message),
    });
  }
  // A hand-written revert may name a short id.
  const whole = (id: string) => (id.length < 40 && commits.find((c) => c.id.startsWith(id))?.id) || id;
  for (const c of commits) c.reverts = c.reverts.map(whole);
  return { commits, trees };
}

/** The commits FROM reaches in BYID, itself too; never past one in SEEN, which grows. */
function reach(from: string | undefined, byId: Map<string, Commit>, seen = new Set<string>()): Set<string> {
  const todo = [from];
  for (let id = todo.pop(); id; id = todo.pop()) {
    const c = byId.get(id);
    if (!c || seen.has(id)) continue;
    seen.add(id);
    todo.push(...c.parents);
  }
  return seen;
}

/** A naming on the trunk: when it came there (ms), and whether its commit is a landing, a merge there. */
export type Named = { at: number; landing: boolean };
/** A commit's work on the trunk, and the merges that brought it there. */
type Brought = Named & { by: string[] };

/**
 * The commits of BYID whose work TIP has, each as it came. A merge brings what its first parent doesn't reach, as git
 * sees it; one that changed nothing of that parent brings none of it and is left out itself, and no later merge
 * brings it either, as git then has it already.
 */
function broughtTo(tip: string, byId: Map<string, Commit>, trees: Map<string, string>): Map<string, Brought> {
  const out = new Map<string, Brought>();
  const seen = new Set<string>();
  /** FROM's own line, oldest first, each merge's other side before it; AT: the landing's time, null on the trunk; BY: its merges. */
  const follow = (from: string | undefined, at: number | null, by: string[]) => {
    const line: Commit[] = [];
    for (let c = byId.get(from ?? ""); c && !seen.has(c.id); c = byId.get(c.parents[0] ?? ""))
      line.unshift(c);
    for (const c of line) {
      seen.add(c.id);
      const sides = c.parents.slice(1);
      if (sides.length && trees.get(c.parents[0] as string) === c.tree) {
        for (const side of sides) reach(side, byId, seen);
        continue;
      }
      for (const side of sides) follow(side, at ?? c.when, [...by, c.id]);
      out.set(c.id, { at: at ?? c.when, landing: at === null && sides.length > 0, by });
    }
  };
  follow(tip, null, []);
  return out;
}

/** The commits REVERT, one that stands, takes back by their ids; of a merge, all it brought too. */
function takenBy(revert: Commit, byId: Map<string, Commit>): Set<string> {
  const out = new Set<string>();
  for (const id of revert.reverts) {
    out.add(id);
    const [first, second] = byId.get(id)?.parents ?? [];
    if (!second) continue;
    const before = reach(first, byId);
    for (const brought of reach(second, byId)) if (!before.has(brought)) out.add(brought);
  }
  return out;
}

/** What the commits between two tags carry (workBetween). */
export type Work = {
  /** each id named, with when its newest naming came onto the trunk (ms), and whether a landing names it */
  named: Map<string, Named>;
  /** the ids a revert took out */
  took: Set<string>;
  /** the commits whose work is there, and their whole messages */
  commits: string[];
  messages: string[];
};

/**
 * What the commits after PREVTAG up to TAG (no PREVTAG: every commit up to TAG) carry: the backlog ids their subjects
 * name, oldest first, former-prefix ids read as current ones, none a revert took out since, by the id or by a commit
 * that names it; and the commits whose work is in TAG, none a merge kept for later (RISA-5646, RISA-5673). COMMITOF:
 * the commits the backlog keeps for an id, asked only where a revert may leave one of several items a landing names.
 */
export function workBetween(
  prevTag: string | null | undefined,
  tag: string,
  {
    git = runGit,
    ids = backlogIds(),
    commitOf = () => undefined,
  }: {
    git?: (args: string[]) => string;
    ids?: ReturnType<typeof backlogIds>;
    commitOf?: (id: string) => string | undefined;
  } = {},
): Work {
  const { commits: read, trees } = readRange(git, prevTag ? `${prevTag}..${tag}` : tag);
  const byId = new Map(read.map((c) => [c.id, c]));
  const brought = broughtTo(git(["rev-parse", `${tag}^{commit}`]).trim(), byId, trees);
  const carried = read.filter((c) => brought.has(c.id));
  // The newest first: a revert that was itself reverted takes nothing.
  const takes = new Map<string, Set<string>>();
  const reverted = new Set<string>();
  for (const c of [...carried].reverse()) {
    if (reverted.has(c.id) || !c.reverts.length) continue;
    const taken = takenBy(c, byId);
    takes.set(c.id, taken);
    for (const id of taken) reverted.add(id);
  }
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  const idsIn = (c: Commit) => [...c.subject.matchAll(find)].map((m) => ids.normalize(m[0]));
  const named = new Map<string, Named>();
  const took = new Set<string>();
  const takeOut = (id: string) => {
    named.delete(id);
    took.add(id);
  };
  const commits = carried.filter((c) => !reverted.has(c.id) && !c.bookkeeping);
  /** Whether what MERGE brought still has work of item ID: a commit that names it, or that the backlog says is its. */
  const stands = (merge: string, id: string) => {
    const own = commits.filter((c) => c.parents.length < 2 && brought.get(c.id)?.by.includes(merge));
    if (own.some((c) => idsIn(c).includes(id))) return true;
    return landedAs(
      { commit: commitOf(id) },
      own.map((c) => c.id),
    );
  };
  for (const c of commits) {
    const undone = [...(takes.get(c.id) ?? [])].flatMap((id) => byId.get(id) ?? []);
    // A revert of the backlog tool's word of an item leaves its work.
    if (undone.length && undone.every((u) => u.bookkeeping)) continue;
    // An item is out with any commit of its own, whatever else named it before: a landing names what it brought. Of a
    // commit that names none, so is an item its merge names and nothing else it brought is of.
    const out = new Set<string>();
    for (const u of undone) {
      // Of a revert taken back, the item is in again.
      if (u.bookkeeping || takesBack(u.subject) || u.reverts.length) continue;
      const own = idsIn(u);
      for (const id of own) out.add(id);
      if (own.length) continue;
      for (const merge of brought.get(u.id)?.by ?? [])
        for (const id of idsIn(byId.get(merge) as Commit)) if (!stands(merge, id)) out.add(id);
    }
    out.forEach(takeOut);
    for (const id of idsIn(c)) {
      // A revert's own subject may name the item it takes back, whatever its type.
      if (takesBack(c.subject) || out.has(id)) takeOut(id);
      else {
        const { at, landing } = brought.get(c.id) as Brought;
        const before = named.get(id);
        const newest = Math.max(at, before?.at ?? 0);
        named.set(id, { at: newest, landing: landing || (before?.landing ?? false) });
        took.delete(id);
      }
    }
  }
  return { named, took, commits: commits.map((c) => c.id), messages: commits.map((c) => c.message) };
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
