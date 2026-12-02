// The release records (chore-automation, US 8): one hub record per shipped release, so every
// machine's dispatcher knows what each release carries (pin bumps, holds that lift when an
// item ships), whichever machine ran the ship.
//
//   { project, version, commit, items: ["RISA-n", …], at }   kind `releases`, key <project>@<version>
//
// The records live only on the hub (loops/hub-kinds.mjs): a down hub throws HubDown.
//
//   itemsBetween(prevTag, tag, { git, ids })  the backlog ids in the commit subjects of
//                         prevTag..tag (no prevTag: the whole history to TAG), oldest first,
//                         once each; a former-prefix id (B-772) read as its own (RISA-772)
//   putRelease(release, opts) / listReleases(opts)   the hub record, written and listed
//   releaseCarrying(id, releases)   the lowest-versioned release carrying ID, or null
//   newestRelease(project, releases)   PROJECT's highest-versioned release, or null
//   notices(release, items)   [{ project, ids }]: each project named by the `notify` field of
//                         an item the release carries, once, with those items' ids
//
// The last three are pure; `git` (args → stdout) and the hub call are injected in tests.
import { execFileSync } from "node:child_process";
import { backlogIds } from "./config.mjs";
import { listHubRecords, putHubRecord } from "./hub-kinds.mjs";
import { compareVersions } from "./link-check.mjs";

/** The hub record kind. */
export const RELEASES_KIND = "releases";

/**
 * @typedef {{ project: string, version: string, commit: string, items: string[], at?: string }} Release
 * @typedef {import("./hub-kinds.mjs").HubKindOpts} HubKindOpts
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
 * Write RELEASE's hub record (kind `releases`, key <project>@<version>). Throws HubDown.
 * @param {Release & HubKindOpts} args
 */
export function putRelease({ project, version, commit, items, at, ...opts }) {
  const when = at ?? new Date(opts.now ?? Date.now()).toISOString();
  const record = { project, version, commit, items: [...items], at: when };
  return putHubRecord({ kind: RELEASES_KIND, key: releaseKey(record), record, at: when, ...opts });
}

/**
 * Every release record on the hub. Throws HubDown.
 * @param {HubKindOpts} [opts]
 * @returns {Release[]}
 */
export const listReleases = (opts = {}) =>
  listHubRecords({ kind: RELEASES_KIND, ...opts }).map((row) => row.record);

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
