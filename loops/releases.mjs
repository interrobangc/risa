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
//                         once each; a former-prefix id (B-772) read as its own (RISA-772)
//   putRelease(release, opts) / listReleases(opts)   the hub record, written (an existing
//                         record's `safe` kept) and listed
//   markSafe({ project, version, by, at }, opts)   re-puts that record with `safe`; throws
//                         when the hub has no record of it
//   safeReleases(project, releases)   PROJECT's releases with a safe mark
//   releaseCarrying(id, releases)   the lowest-versioned release carrying ID, or null
//   newestRelease(project, releases)   PROJECT's highest-versioned release, or null
//   notices(release, items)   [{ project, ids }]: each project named by the `notify` field of
//                         an item the release carries, once, with those items' ids
//
// releaseCarrying, newestRelease, safeReleases and notices are pure; `git` (args → stdout) and the hub call are injected in tests.
import { execFileSync } from "node:child_process";
import { backlogIds } from "./config.mjs";
import { listHubRecords, putHubRecord } from "./store/hub-kinds.ts";
import { compareVersions } from "./link-check.mjs";

/** The hub record kind. */
export const RELEASES_KIND = "releases";

/**
 * @typedef {{ at: string, by: string }} SafeMark
 * @typedef {{ project: string, version: string, commit: string, items: string[], at?: string,
 *   safe?: SafeMark }} Release
 * @typedef {import("./store/hub-kinds.ts").HubKindOpts} HubKindOpts
 */

/** The default git: ARGS run in the current folder, stdout returned. @param {string[]} args */
const runGit = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * The backlog ids named in the subjects of the commits after PREVTAG up to TAG (no PREVTAG:
 * every commit up to TAG), oldest first, each once; former-prefix ids read as current ones.
 * @param {string | null | undefined} prevTag
 * @param {string} tag
 * @param {{ git?: (args: string[]) => string, ids?: ReturnType<typeof backlogIds> }} [opts]
 * @returns {string[]}
 */
export function itemsBetween(prevTag, tag, { git = runGit, ids = backlogIds() } = {}) {
  const range = prevTag ? `${prevTag}..${tag}` : tag;
  const subjects = git(["log", "--reverse", "--format=%s", range, "--"]);
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  const seen = new Set();
  for (const subject of subjects.split("\n"))
    for (const m of subject.matchAll(find)) seen.add(ids.normalize(m[0]));
  return [...seen];
}

/** A release's hub key. @param {{ project: string, version: string }} r */
export const releaseKey = (r) => `${r.project}@${r.version}`;

/**
 * Write RELEASE's hub record (kind `releases`, key <project>@<version>), keeping the `safe`
 * mark of the record it replaces: it lists the records first. Throws HubDown.
 * @param {Release & HubKindOpts} args
 */
export function putRelease({ project, version, commit, items, at, safe: _safe, ...opts }) {
  const when = at ?? new Date(opts.now ?? Date.now()).toISOString();
  const prior = findRelease(project, version, listReleases(opts));
  /** @type {Release} */
  const record = { project, version, commit, items: [...items], at: when };
  if (prior?.safe) record.safe = prior.safe;
  return putHubRecord({ kind: RELEASES_KIND, key: releaseKey(record), record, at: when, ...opts });
}

/**
 * Every release record on the hub. Throws HubDown.
 * @param {HubKindOpts} [opts]
 * @returns {Release[]}
 */
export const listReleases = (opts = {}) =>
  listHubRecords({ kind: RELEASES_KIND, ...opts }).map((row) => row.record);

/** PROJECT's release VERSION among RELEASES, or null. */
const findRelease = (
  /** @type {string} */ project,
  /** @type {string} */ version,
  /** @type {Release[]} */ releases,
) => releases.find((r) => r.project === project && r.version === version) ?? null;

/**
 * Mark PROJECT's release VERSION safe: its whole hub record re-put (the hub's put replaces
 * it) with `safe: { at, by }`. Throws when the hub has no record of it, HubDown when down.
 * @param {{ project: string, version: string, by: string, at?: string } & HubKindOpts} args
 * @returns {Release} the record written
 */
export function markSafe({ project, version, by, at, ...opts }) {
  const found = findRelease(project, version, listReleases(opts));
  if (!found) throw new Error(`no release record for ${project}@${version}`);
  const when = at ?? new Date(opts.now ?? Date.now()).toISOString();
  const record = { ...found, safe: { at: when, by } };
  putHubRecord({ kind: RELEASES_KIND, key: releaseKey(record), record, at: when, ...opts });
  return record;
}

/**
 * PROJECT's releases with a safe mark, in RELEASES' order.
 * @param {string} project
 * @param {Release[]} releases
 * @returns {Release[]}
 */
export const safeReleases = (project, releases) => releases.filter((r) => r.project === project && r.safe);

/** Whether A's version is below B's. @param {Release} a @param {Release} b */
const below = (a, b) => compareVersions(a.version, b.version) < 0;

/**
 * The lowest-versioned release whose items name ID, or null.
 * @param {string} id
 * @param {Release[]} releases
 * @returns {Release | null}
 */
export function releaseCarrying(id, releases) {
  const want = id.toUpperCase();
  let found = null;
  for (const r of releases)
    if ((r.items ?? []).some((i) => i.toUpperCase() === want) && (!found || below(r, found))) found = r;
  return found;
}

/**
 * PROJECT's highest-versioned release, or null.
 * @param {string} project
 * @param {Release[]} releases
 * @returns {Release | null}
 */
export function newestRelease(project, releases) {
  let found = null;
  for (const r of releases) if (r.project === project && (!found || below(found, r))) found = r;
  return found;
}

/**
 * Who to tell about RELEASE: for each item it carries with a `notify` field (project names,
 * comma-separated), each named project once, in first-named order, with those items' ids.
 * @param {Release} release
 * @param {{ id: string, notify?: string }[]} items
 * @returns {{ project: string, ids: string[] }[]}
 */
export function notices(release, items) {
  const carried = new Set((release.items ?? []).map((i) => i.toUpperCase()));
  /** @type {Map<string, string[]>} */
  const told = new Map();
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
