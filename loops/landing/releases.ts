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
//   workBetween(prevTag, tag, { git, ids, items })   those ids and those whose commit the backlog's ITEMS
//                         keep, each with its landing; and the commits whose work is in TAG: none a merge
//                         brought nothing of, none reverted, none the backlog tool's own bookkeeping
//   itemsCarried(work, items, ids)   those of them that have landed: what a release names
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
import { breakingSince, carriedItem, commitsOf, landedAs, SHORTEST } from "./tag-rules.ts";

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

/** A subject's scope and what it says, the ids at its end left out. */
const saidIn = (subject: string) => {
  const [, scope = "", text = subject] = /^\w+(?:\(([^)]*)\))?!?:\s*(.*)$/.exec(subject) ?? [];
  return { scope, text: text.replace(/\s*\([^()]*\)\s*$/, "").toLowerCase() };
};

/**
 * Whether all that LANDING says is breaking is said by BREAKING, commits it brought: each such line, and a breaking
 * subject where one of them has its words, or its scope and no commit of REST, the other work there, has its words.
 * In doubt it is the landing's own word, as a release that hides a breaking change costs more than one that names
 * too many.
 */
function repeats(landing: Commit, breaking: Commit[], rest: Commit[]): boolean {
  const lines = (m: string) => m.split("\n").filter((l) => breakingSince([`\n${l}`]));
  const said = new Set(breaking.flatMap((o) => lines(o.message)));
  if (lines(landing.message).some((l) => !said.has(l))) return false;
  if (!breakingSince([landing.subject])) return true;
  const its = saidIn(landing.subject);
  const inWords = (o: Commit) => {
    const { text } = saidIn(o.subject);
    return text !== "" && its.text.includes(text);
  };
  const inScope = its.scope !== "" && breaking.some((o) => saidIn(o.subject).scope === its.scope);
  return breaking.some(inWords) || (inScope && !rest.some(inWords));
}

/** What a message says it reverts, by a commit's id as short as the backlog may keep it, and the parent a merge's goes back to. */
const UNDOES = new RegExp(
  `^This reverts commit ([0-9a-f]{${SHORTEST},40})\\b(?:,\\s+reversing\\s+changes\\s+made\\s+to\\s+([0-9a-f]{${SHORTEST},40})\\b)?`,
  "gm",
);

/** dev-sync's merge of the remote trunk into the local one (landing-lib.sh): its other side is the trunk too. */
const JOINS_TRUNKS = /^chore\(dev\): merge origin\/\S+ after /;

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
  /** of each of those, the parent its message says it goes back to (a merge's), or "" */
  kept: string[];
  /** the backlog tool's own: it names an item it writes of, none it carries */
  bookkeeping: boolean;
};

/** The commits of RANGE, oldest first, the tree of each and of the commits it starts from, and what reads one outside it. */
function readRange(git: (args: string[]) => string, range: string) {
  const format = "%m%x1f%H%x1f%T%x1f%P%x1f%ct%x1f%s%x1f%B%x00";
  const read = (args: string[]) => {
    const log = git(["log", `--format=${format}`, ...args, "--"]);
    return log.split("\0").flatMap((entry) => {
      const [mark = "", id = "", tree = "", parents = "", when = "", subject = "", message = ""] = entry
        .replace(/^\n/, "")
        .split("\x1f");
      const undone = [...message.matchAll(UNDOES)];
      const c: Commit = {
        ...{ id, tree, subject, message, when: Number(when) * 1000 },
        parents: parents.split(" ").filter(Boolean),
        reverts: undone.map((m) => m[1] as string),
        kept: undone.map((m) => m[2] ?? ""),
        bookkeeping: false,
      };
      return id ? [{ mark, c }] : [];
    });
  };
  const all = read(["--boundary", "--topo-order", "--reverse", range]);
  const trees = new Map(all.map(({ c }) => [c.id, c.tree]));
  const commits = all.filter(({ mark }) => mark !== "-").map(({ c }) => c);
  const known = new Map<string, Commit | null>(commits.map((c) => [c.id, c]));
  /**
   * The commit ID, whole or short, a revert names: one of the range, or one before it; null: git has none such (another
   * repo's, or one this clone never had). A git that fails for another reason throws, as an item could be left in on it.
   */
  const named = (id: string): Commit | null => {
    const short = id.length < 40 ? commits.find((c) => c.id.startsWith(id)) : undefined;
    if (short) return short;
    const had = known.get(id);
    if (had !== undefined) return had;
    let there = true;
    try {
      git(["rev-parse", "--verify", "--quiet", `${id}^{commit}`]);
    } catch (e) {
      if ((e as { status?: unknown }).status !== 1)
        throw new Error(`the commit ${id} a revert names couldn't be looked up`, { cause: e });
      there = false;
    }
    const found = there ? (read(["-1", id])[0]?.c ?? null) : null;
    if (found) settle(found);
    known.set(id, found);
    return found;
  };
  /** Whether C is the backlog tool's own, or git's revert or reapply of one. */
  const settle = (c: Commit) => {
    c.reverts = c.reverts.map((id) => named(id)?.id ?? id);
    const { inner } = unquoted(c.subject);
    const of = inner === c.subject || !c.reverts.length ? null : named(c.reverts[0] as string);
    if (inner === c.subject) c.bookkeeping = backlog().isBacklogMessage(c.message);
    else c.bookkeeping = of ? of.bookkeeping : backlog().isBacklogSubject(inner);
  };
  commits.forEach(settle);
  return { commits, trees, commitNamed: named };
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
      const joins = at === null && JOINS_TRUNKS.test(c.subject);
      for (const side of sides) follow(side, joins ? null : (at ?? c.when), joins ? by : [...by, c.id]);
      out.set(c.id, { at: at ?? c.when, landing: at === null && !joins && sides.length > 0, by });
    }
  };
  follow(tip, null, []);
  return out;
}

/** Whether REVERT, by its Nth id, goes back to another parent of the merge C than its first (`git revert -m 2`): the branch's work stays. */
const keepsBranch = (revert: Commit, n: number, c: Commit | null | undefined): boolean => {
  const kept = revert.kept[n];
  return Boolean(kept && c && c.parents.slice(1).some((p) => p.startsWith(kept)));
};

/**
 * The commits REVERT, one that stands, takes back by their ids, each looked up by NAMED; of a merge, all it brought to
 * the parent gone back to: where that isn't its first, what the first had, and neither the merge nor its branch.
 */
function takenBy(
  revert: Commit,
  byId: Map<string, Commit>,
  named: (id: string) => Commit | null,
): Set<string> {
  const out = new Set<string>();
  for (const [n, id] of revert.reverts.entries()) {
    const c = byId.get(id) ?? named(id);
    const branch = keepsBranch(revert, n, c);
    if (!branch) out.add(id);
    const parents = byId.get(id)?.parents ?? [];
    if (parents.length < 2) continue;
    const stays = branch ? parents.find((p) => p.startsWith(revert.kept[n] as string)) : parents[0];
    const before = reach(stays, byId);
    for (const from of parents)
      if (from !== stays) for (const brought of reach(from, byId)) if (!before.has(brought)) out.add(brought);
  }
  return out;
}

/** What the commits between two tags carry (workBetween). */
export type Work = {
  /** each id named, with when its newest naming came onto the trunk (ms), and whether a landing's subject names it */
  named: Map<string, Named>;
  /** the commits whose work is there, and their whole messages */
  commits: string[];
  messages: string[];
};
/** What the backlog says of an item's commits: whose work one is, though its subject names none. */
type Kept = { id: string; commit?: string };

/** The ids of ITEMS a commit is the work of. */
function ownersIn(items: Kept[], ids: ReturnType<typeof backlogIds>): (commit: string) => string[] {
  // By their first characters: a backlog's thousands of items are asked of each commit.
  const by = new Map<string, Kept[]>();
  for (const item of items)
    for (const commit of commitsOf(item)) {
      const at = commit.slice(0, SHORTEST).toLowerCase();
      by.set(at, [...(by.get(at) ?? []), item]);
    }
  return (commit) =>
    (by.get(commit.slice(0, SHORTEST)) ?? [])
      .filter((item) => landedAs(item, [commit]))
      .map((item) => ids.normalize(item.id));
}

/**
 * What the commits after PREVTAG up to TAG (no PREVTAG: every commit up to TAG) carry: the backlog ids their subjects
 * name, or the backlog's ITEMS keep them under, oldest first, former-prefix ids read as current ones, none a revert
 * took out since, by the id or by a commit of its work; and the commits whose work is in TAG, none a merge kept for
 * later (RISA-5646, RISA-5673).
 */
export function workBetween(
  prevTag: string | null | undefined,
  tag: string,
  opts: { git?: (args: string[]) => string; ids?: ReturnType<typeof backlogIds>; items?: () => Kept[] } = {},
): Work {
  const { git = runGit, ids = backlogIds(), items = () => [] } = opts;
  // Once: a branch's name may move on between two reads.
  const tip = git(["rev-parse", `${tag}^{commit}`]).trim();
  const { commits: read, trees, commitNamed } = readRange(git, prevTag ? `${prevTag}..${tip}` : tip);
  if (!read.length) return { named: new Map(), commits: [], messages: [] };
  const byId = new Map(read.map((c) => [c.id, c]));
  const brought = broughtTo(tip, byId, trees);
  const carried = read.filter((c) => brought.has(c.id));
  // The newest first: a revert that was itself reverted takes nothing.
  const takes = new Map<string, Set<string>>();
  const reverted = new Set<string>();
  for (const c of [...carried].reverse()) {
    if (reverted.has(c.id) || !c.reverts.length) continue;
    const taken = takenBy(c, byId, commitNamed);
    takes.set(c.id, taken);
    for (const id of taken) reverted.add(id);
  }
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  const idsIn = (c: Commit) => [...c.subject.matchAll(find)].map((m) => ids.normalize(m[0]));
  const owners = ownersIn(items(), ids);
  const idsOf = (c: Commit) => [...new Set([...idsIn(c), ...owners(c.id)])];
  const commits = carried.filter((c) => !reverted.has(c.id) && !c.bookkeeping);
  const under = (merge: string, id: string) => brought.get(id)?.by.includes(merge) ?? false;
  /** The commits MERGE brought that stand and are work: no merge, nor a revert but one that is an item's own work. */
  const workUnder = (merge: string) =>
    commits.filter(
      (o) =>
        o.parents.length < 2 &&
        under(merge, o.id) &&
        (asWork.has(o.id) || (!takesBack(o.subject) && !takes.has(o.id))),
    );

  const named = new Map<string, Named>();
  /** The ids out as things stand, each with the commit that took it. */
  const took = new Map<string, string>();
  /** The commits C, a revert, says it takes back, in the range or before it. */
  const undoneBy = (c: Commit) => c.reverts.flatMap((id) => byId.get(id) ?? commitNamed(id) ?? []);
  /** The landing that brought C, a commit of an older release, onto the trunk up to TO; null where it was made there. */
  const landingBefore = (c: Commit, to = prevTag): Commit | null => {
    if (!to) return null;
    const since = (how: string) =>
      git(["rev-list", how, `${c.id}..${to}`])
        .split("\n")
        .filter(Boolean);
    const trunk = new Set(since("--first-parent"));
    const first = since("--ancestry-path").findLast((id) => trunk.has(id));
    const landing = first ? commitNamed(first) : null;
    if (!landing || landing.parents.length < 2) return null;
    if (!git(["rev-list", "-1", c.id, `^${landing.parents[0]}`]).trim()) return null;
    return JOINS_TRUNKS.test(landing.subject) ? landingBefore(c, landing.parents[1]) : landing;
  };
  /**
   * The reverts that were an item's own work, each with those items: the backlog has the revert as the item's, or the
   * landing that brought it, and nothing before it, nor what it takes back, is of the item.
   */
  const asWork = new Map<string, string[]>();
  const ownedRevert = (c: Commit): string[] => {
    const landings = byId.has(c.id) ? (brought.get(c.id)?.by ?? []) : [landingBefore(c)?.id ?? ""];
    const theirs = landings.flatMap(owners);
    const own = [...owners(c.id), ...idsIn(c).filter((id) => theirs.includes(id))];
    const undone = new Set(undoneBy(c).flatMap(idsOf));
    return [...new Set(own)].filter((id) => !undone.has(id));
  };
  const namedBefore = new Set<string>();
  for (const c of carried.filter((o) => !o.bookkeeping)) {
    const first =
      takesBack(c.subject) || c.reverts.length ? ownedRevert(c).filter((id) => !namedBefore.has(id)) : [];
    if (first.length) asWork.set(c.id, first);
    for (const id of idsOf(c)) namedBefore.add(id);
  }
  /**
   * The items C, a revert, is the work of. Of one before the range: those it has in the backlog, but for one whose
   * work it took back, as an item keeps the newest commit naming it (hotfixNamed).
   */
  const workOf = (c: Commit): string[] => {
    if (byId.has(c.id)) return asWork.get(c.id) ?? [];
    if (!takesBack(c.subject) && !c.reverts.length) return [];
    return ownedRevert(c);
  };
  /** What C, a revert, leaves of such work: each item, and whether it is in; undoing goes by turns, however deep. */
  const workLeft = (c: Commit): [id: string, there: boolean][] => {
    const own = workOf(c);
    const undone = undoneBy(c).flatMap(workLeft);
    return [
      ...own.map((id): [string, boolean] => [id, true]),
      ...undone.flatMap(([id, there]): [string, boolean][] => (own.includes(id) ? [] : [[id, !there]])),
    ];
  };
  /** What C, a revert, takes back in the end, and what it puts back: a revert of a revert, however deep. BY: the revert that names it, and its place there. */
  const workMoved = (c: Commit): { work: Commit; by: Commit; n: number; there: boolean }[] =>
    c.reverts.flatMap((id, n) => {
      const u = byId.get(id) ?? commitNamed(id);
      if (!u) return [];
      if (!u.reverts.length) return [{ work: u, by: c, n, there: false }];
      return workMoved(u).map((w) => ({ ...w, there: !w.there }));
    });
  /** Whether what LANDING, of an older release, says is breaking is said by other work it brought than W. */
  const saysOfOthers = (landing: Commit, w: Commit): boolean => {
    if (!breakingSince([landing.message])) return false;
    const others = git(["rev-list", "--no-merges", `${landing.parents[0]}..${landing.id}`])
      .split("\n")
      .flatMap((id) => (id && id !== w.id ? (commitNamed(id) ?? []) : []))
      .filter((o) => breakingSince([o.message]));
    return others.length > 0 && repeats(landing, others, [w]);
  };
  /** The work of an older release that C puts back, an earlier revert having taken it out: a merge's is what it brought. */
  const restored = (c: Commit): Work[] =>
    workMoved(c).flatMap(({ work: w, by, n, there }) => {
      if (!there || byId.has(w.id) || w.bookkeeping) return [];
      if (w.parents.length > 1) {
        const [first = "", second = ""] = w.parents;
        return [keepsBranch(by, n, w) ? workBetween(second, first, opts) : workBetween(first, w.id, opts)];
      }
      const [landing, own] = [landingBefore(w), idsOf(w)];
      const theirs = landing ? idsOf(landing) : [];
      // Of a landing that names several, nothing says whose it is.
      const known = own.length || theirs.length > 1 ? own : theirs;
      // What its landing said of it holds again, that it is breaking too; not what other work it brought said.
      const its = landing && (!own.length || own.some((id) => theirs.includes(id)));
      const words = its && !saysOfOthers(landing, w) ? [landing.message] : [];
      return [
        {
          named: new Map(known.map((id) => [id, { at: w.when, landing: false }])),
          ...{ commits: [w.id], messages: [w.message, ...words] },
        },
      ];
    });
  /** Where an id was last taken out, by its name or by a commit. */
  const outAt = new Map<string, number>();
  /** Where an id was last taken out by its name alone: its work before then is out, done anew since or not. */
  const outByName = new Map<string, number>();
  /** What a revert C takes back of work: each item of it; NONE known of a commit it takes back: `unsaid`. */
  const takenOut = (c: Commit) => {
    const undone = [...(takes.get(c.id) ?? [])].map((id) => byId.get(id) ?? commitNamed(id));
    const out = new Set(workLeft(c).flatMap(([id, there]) => (there ? [] : [id])));
    // Of a revert taken back, the item is in again; of the backlog tool's word of an item, its work is as it was.
    const work = undone.filter((u) => !u || !(u.bookkeeping || takesBack(u.subject) || u.reverts.length));
    for (const u of work) {
      if (!u) continue;
      // An item is out with any commit of its own, whatever else named it before: a landing names what it brought. Of
      // a commit nothing gives an item, so is an item its merge names and nothing else it brought is of.
      const own = idsOf(u);
      for (const id of own) out.add(id);
      if (own.length) continue;
      for (const merge of brought.get(u.id)?.by ?? []) {
        const stand = new Set(workUnder(merge).flatMap(idsOf));
        for (const id of idsIn(byId.get(merge) as Commit)) if (!stand.has(id)) out.add(id);
      }
    }
    for (const id of workOf(c)) out.delete(id);
    const noted = undone.length > 0 && undone.every((u) => u?.bookkeeping);
    return { out, noted, unsaid: work.length > 0 && !out.size };
  };
  /** Whether MERGE brought work of item ID, or of none known. */
  const bringsOf = (merge: string, id: string) =>
    workUnder(merge)
      .map(idsOf)
      .some((of) => !of.length || of.includes(id));
  for (const [at, c] of commits.entries()) {
    const { out, noted, unsaid } = takenOut(c);
    if (noted) continue;
    const takeOut = (id: string, byName: boolean) => {
      named.delete(id);
      took.set(id, c.id);
      outAt.set(id, at);
      if (byName) outByName.set(id, at);
    };
    for (const id of out) takeOut(id, false);
    const [said, own] = [idsIn(c), [...owners(c.id), ...workOf(c)]];
    const quoted = unquoted(c.subject).inner !== c.subject;
    const again = new Map(restored(c).flatMap((w) => [...w.named]));
    // Git's own revert of a revert: the work it names is in again, as it was. Where it names that revert's commit, that
    // one alone is undone, and was never gone by: an earlier withdrawal stands.
    if (quoted && !takesBack(c.subject) && !undoneBy(c).length)
      for (const id of said) {
        outByName.delete(id);
        outAt.delete(id);
      }
    // Git's own revert of a merge that keeps its branch names the merge's items, whose work stays.
    const branchKept =
      quoted &&
      takesBack(c.subject) &&
      c.reverts.some((id, n) => keepsBranch(c, n, byId.get(id) ?? commitNamed(id)));
    const backIn = new Set(
      workLeft(c).flatMap(([id, there]) => (there && !workOf(c).includes(id) ? [id] : [])),
    );
    const came = brought.get(c.id) as Brought;
    for (const id of new Set([...said, ...own, ...again.keys()])) {
      if (out.has(id) || branchKept || (backIn.has(id) && !again.has(id))) continue;
      const isOwn = own.includes(id);
      // Git's quoted subject names all a merge named; what it puts back is what the merge had brought.
      if (quoted && again.size && !again.has(id) && !isOwn) continue;
      // A revert's subject names what it takes back, whatever its type. Not where the backlog has the revert as the
      // item's work and nothing before it names the item: a hotfix's item keeps the newest commit naming it, which may
      // be the one that took it back (hotfixNamed).
      const anew = isOwn && !named.has(id) && !took.has(id);
      if (said.includes(id) && !anew && !again.has(id) && (unsaid || takesBack(c.subject))) {
        takeOut(id, !unsaid);
        continue;
      }
      // A landing restores nothing taken back on the branch it brings, the item's own commit by the backlog or not; nor
      // does its subject what nothing it brings can be of.
      const gone = took.get(id);
      if (gone && c.parents.length > 1 && (under(c.id, gone) || (!isOwn && !bringsOf(c.id, id)))) continue;
      const before = named.get(id);
      const landing =
        (came.landing && said.includes(id)) || Boolean(before?.landing || again.get(id)?.landing);
      named.set(id, { at: Math.max(came.at, before?.at ?? 0), landing });
      took.delete(id);
    }
  }
  /**
   * The items of C, work: where nothing gives it one, those its landings name that nothing else they brought is of,
   * or all of those where each has other work there too.
   */
  const itemsOf = (c: Commit): string[] => {
    const own = idsOf(c);
    if (own.length) return own;
    return (brought.get(c.id)?.by ?? []).flatMap((merge) => {
      const others = new Set(
        carried.filter((o) => o.parents.length < 2 && !o.bookkeeping && under(merge, o.id)).flatMap(idsOf),
      );
      const names = idsIn(byId.get(merge) as Commit);
      const left = names.filter((id) => !others.has(id));
      return left.length ? left : names;
    });
  };
  /**
   * Whether C is work of items alone that a later revert took back by their ids: its commit isn't named, and is out
   * too. It stays out where an item is done anew: that is other work, breaking or not by itself. A landing goes once
   * its items were all taken out, since or on the branch it brought, and nothing it brought of theirs stands.
   */
  const takenBack = (c: Commit, at: number): boolean => {
    if (takesBack(c.subject) && !asWork.has(c.id)) return false;
    if (c.parents.length < 2) {
      const of = itemsOf(c);
      return of.length > 0 && of.every((id) => (outByName.get(id) ?? -1) > at);
    }
    const own = idsOf(c);
    const isOut = (id: string) => {
      const when = outAt.get(id) ?? -1;
      return when > at || (when >= 0 && under(c.id, (commits[when] as Commit).id));
    };
    return (
      own.length > 0 &&
      own.every(isOut) &&
      !workUnder(c.id).some((o) => stands(o) && idsOf(o).some((id) => own.includes(id)))
    );
  };
  const place = new Map(commits.map((c, at) => [c.id, at]));
  const stands = (c: Commit) => {
    const at = place.get(c.id);
    return at !== undefined && !takenBack(c, at);
  };
  const there = commits.filter(stands);
  /** Whether C, a landing, only repeats what its branch says is breaking of the items it names, none of which stands. */
  const repeatsGone = (c: Commit) => {
    if (c.parents.length < 2 || !breakingSince([c.message])) return false;
    const its = idsOf(c);
    const breaking = carried.filter(
      (o) =>
        o.parents.length < 2 &&
        under(c.id, o.id) &&
        breakingSince([o.message]) &&
        (!its.length || itemsOf(o).some((id) => its.includes(id))),
    );
    const rest = workUnder(c.id).filter((o) => !breaking.includes(o) && stands(o));
    return breaking.length > 0 && !breaking.some(stands) && repeats(c, breaking, rest);
  };
  /** What C put back of an older release, but for what was taken back again since: by its commit, or its items by name. */
  const stillBack = (c: Commit) =>
    restored(c).map((w) => {
      const gone = w.commits.flatMap((id) => {
        const o = commitNamed(id);
        const its = o ? idsOf(o) : [];
        const byName =
          its.length > 0 && its.every((i) => (outByName.get(i) ?? -1) > (place.get(c.id) as number));
        return o && (reverted.has(id) || byName) ? [o] : [];
      });
      const [ids, words] = [new Set(gone.map((o) => o.id)), new Set(gone.map((o) => o.message))];
      return {
        commits: w.commits.filter((id) => !ids.has(id)),
        messages: ids.size === w.commits.length ? [] : w.messages.filter((m) => !words.has(m)),
      };
    });
  const older = there.flatMap(stillBack);
  return {
    named,
    commits: [...there.map((c) => c.id), ...older.flatMap((w) => w.commits)],
    messages: [
      ...there.filter((c) => !repeatsGone(c)).map((c) => c.message),
      ...older.flatMap((w) => w.messages),
    ],
  };
}

/**
 * The items WORK carries, for the tag proposal and the release's record alike: each id named whose item of ITEMS has
 * landed (carriedItem), or that a landing names. One ITEMS doesn't know needs the landing.
 */
export function itemsCarried<T extends Kept & Parameters<typeof carriedItem>[0]>(
  { named, commits }: Work,
  items: T[],
  ids: ReturnType<typeof backlogIds>,
): { id: string; at: number; item?: T }[] {
  const byId = new Map(items.map((i) => [ids.normalize(i.id), i]));
  return [...named].flatMap(([id, { at, landing }]) => {
    const item = byId.get(id);
    return (item ? carriedItem(item, { commits, landing }) : landing) ? [{ id, at, item }] : [];
  });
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
