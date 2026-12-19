// A trunk merge that only renumbered the branch's migration (RISA-4659): another topic
// landed the number first, and the merge gave the branch's migration the next one, its SQL
// the same bytes. A review's carry (codex-review.ts's carryCheck) takes such a merge.
//
//   - renumbered({ run, folder, ours, theirs, merge }): reads the folder at the merge, its
//     two parents and their merge base. Null unless all of this holds:
//       - each `.sql` migration of the branch's own (isMigration) is in the merge under the
//         same name but for its number, above every trunk number, in the same order, with
//         the same bytes, and at least one number changed;
//       - with drizzle's meta/_journal.json: every trunk entry is unchanged, and the
//         branch's follow, changed only in idx, tag and `when`, each `when` later than the
//         trunk's last (drizzle skips an older one);
//       - each of their meta/<number>_snapshot.json is the branch's own change to the
//         schema made on the snapshot before it, whose id is its prevId;
//       - the number they left holds what the trunk has there.
//     Else { files, renames }: the paths those rules judged (the caller compares every other
//     one), and each own migration's name before and after. Throws when git or JSON can't be read.
import { isDeepStrictEqual } from "node:util";

import { getValue, loadConfig } from "../config/config.ts";
import { DEFAULT_MIGRATIONS, isMigration } from "./land-migrations.ts";

/** A migration's name before and after a merge (the same when it kept its number). */
export type Rename = { from: string; to: string };

/** The migrations folder in CONFIG (the loaded one by default), or "" when none loads: no renumbering then carries. */
export function migrationsFolder(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string {
  try {
    const c = config ?? loadConfig().config;
    return String(getValue(c, "paths.migrations").value || DEFAULT_MIGRATIONS).replace(/\/+$/, "");
  } catch (e) {
    warn(
      `codex-review: no renumbered migration carries a review: the config didn't load (${e instanceof Error ? e.message : e})`,
    );
    return "";
  }
}

const JOURNAL = "meta/_journal.json";
const NO_SNAPSHOT = "00000000-0000-0000-0000-000000000000";

/** A migration name's number, as written. */
export const numberOf = (name: string): string => /^\d+/.exec(name)?.[0] ?? "";
const snapshotOf = (name: string): string => `meta/${numberOf(name)}_snapshot.json`;
const byNumber = (a: string, b: string): number => Number(numberOf(a)) - Number(numberOf(b));

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** OURS' change from BASE made on THEIRS, key by key; throws where both changed one value. */
function mergeJson(base: unknown, ours: unknown, theirs: unknown): unknown {
  if (isDeepStrictEqual(ours, base)) return theirs;
  if (isDeepStrictEqual(theirs, base) || isDeepStrictEqual(ours, theirs)) return ours;
  if (!isObject(ours) || !isObject(theirs)) throw new Error("both sides changed one value");
  const was = isObject(base) ? base : {};
  const out: Json = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const value = mergeJson(was[key], ours[key], theirs[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function renumbered({
  run,
  folder,
  ours,
  theirs,
  merge,
}: {
  run: (args: string[]) => string;
  folder: string;
  ours: string;
  theirs: string;
  merge: string;
}): { files: string[]; renames: Rename[] } | null {
  /** The folder's files at REV, by path in it: mode, type and blob. */
  const list = (rev: string): Map<string, string> =>
    new Map(
      run(["ls-tree", "-r", "-z", "--full-tree", rev, "--", `${folder}/`])
        .split("\0")
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf("\t");
          return [line.slice(tab + 1 + folder.length + 1), line.slice(0, tab)];
        }),
    );
  const base = run(["merge-base", ours, theirs]).trim();
  const [was, mine, trunk, now] = [list(base), list(ours), list(theirs), list(merge)];
  const json = (rev: string, file: string): Json => {
    const value = JSON.parse(run(["show", `${rev}:${folder}/${file}`]));
    if (!isObject(value)) throw new Error(`${file} at ${rev} isn't an object`);
    return value;
  };

  // The branch's own migrations, and the ones the merge has beside the trunk's.
  const added = (files: Map<string, string>, than: Map<string, string>) =>
    [...files.keys()].filter((f) => isMigration(f) && !than.has(f)).toSorted(byNumber);
  const own = added(mine, was);
  const moved = added(now, trunk);
  if (!own.length || own.length !== moved.length) return null;
  const renames = own.map((from, i) => ({ from, to: moved[i] as string }));
  if (renames.every(({ from, to }) => from === to)) return null;
  let last = Math.max(-1, ...[...trunk.keys()].filter(isMigration).map((f) => Number(numberOf(f))));
  for (const { from, to } of renames) {
    if (from.slice(numberOf(from).length) !== to.slice(numberOf(to).length)) return null;
    if (mine.get(from) !== now.get(to) || Number(numberOf(to)) <= last) return null;
    last = Number(numberOf(to));
  }
  const before = renames.map((r) => r.from);
  const after = renames.map((r) => r.to);

  if ([was, mine, trunk, now].some((files) => files.has(JOURNAL))) {
    // A folder new to both sides has no journal at the base; the other three must.
    const none = { entries: [] as unknown[] };
    const journal = (rev: string) => {
      const { entries, ...rest } = json(rev, JOURNAL);
      if (!Array.isArray(entries) || !entries.every(isObject)) throw new Error(`no entries at ${rev}`);
      return { rest, entries: entries as Json[] };
    };
    const baseEntries = was.has(JOURNAL) ? journal(base).entries : none.entries;
    const [o, t, m] = [journal(ours), journal(theirs), journal(merge)];
    if (!isDeepStrictEqual(o.rest, t.rest) || !isDeepStrictEqual(m.rest, t.rest)) return null;
    if (!isDeepStrictEqual(o.entries.slice(0, baseEntries.length), baseEntries)) return null;
    if (!isDeepStrictEqual(m.entries.slice(0, t.entries.length), t.entries)) return null;
    const ownEntries = o.entries.slice(baseEntries.length);
    const newEntries = m.entries.slice(t.entries.length);
    if (ownEntries.length !== renames.length || newEntries.length !== renames.length) return null;
    const latest = Math.max(-1, ...t.entries.map((e) => Number(e.when)));
    const lastIdx = t.entries.length ? Number(t.entries.at(-1)?.idx) : -1;
    for (const [i, { from, to }] of renames.entries()) {
      const [entry, next] = [ownEntries[i] as Json, newEntries[i] as Json];
      if (entry.tag !== from.replace(/\.sql$/, "")) return null;
      if (typeof next.when !== "number" || !(next.when > latest)) return null;
      const expected = { ...entry, idx: lastIdx + 1 + i, tag: to.replace(/\.sql$/, ""), when: next.when };
      if (!isDeepStrictEqual(next, expected)) return null;
    }
    before.push(JOURNAL);
    after.push(JOURNAL);
  }

  /** The snapshot before migration NAME's at REV (the highest numbered below it), or null. */
  const snapshotBefore = (rev: string, files: Map<string, string>, name: string): Json | null => {
    const file = [...files.keys()]
      .filter((f) => /^meta\/\d+_snapshot\.json$/.test(f))
      .map((f) => ({ f, n: Number(numberOf(f.slice("meta/".length))) }))
      .filter(({ n }) => n < Number(numberOf(name)))
      .toSorted((a, b) => b.n - a.n)[0]?.f;
    return file ? json(rev, file) : null;
  };
  const schema = ({ id: _id, prevId: _prevId, ...rest }: Json): Json => rest;
  for (const { from, to } of renames) {
    const [old, next] = [snapshotOf(from), snapshotOf(to)];
    if (!mine.has(old) && !now.has(next)) continue;
    if (!mine.has(old) || !now.has(next) || was.has(old) || trunk.has(next)) return null;
    const [reviewed, made] = [json(ours, old), json(merge, next)];
    const [beforeOurs, beforeMade] = [snapshotBefore(ours, mine, from), snapshotBefore(merge, now, to)];
    if (made.prevId !== (beforeMade ? beforeMade.id : NO_SNAPSHOT)) return null;
    if (typeof made.id !== "string" || made.id === made.prevId) return null;
    const expected = mergeJson(schema(beforeOurs ?? {}), schema(reviewed), schema(beforeMade ?? {}));
    if (!isDeepStrictEqual(schema(made), expected)) return null;
    before.push(old);
    after.push(next);
  }

  // A path the branch's files left holds the trunk's file there, or none.
  const kept = new Set(after);
  if (!before.every((f) => kept.has(f) || now.get(f) === trunk.get(f))) return null;
  return { files: [...new Set([...before, ...after])].map((f) => `${folder}/${f}`), renames };
}
