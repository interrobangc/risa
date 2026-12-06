// test-shards.mjs: Risa's own CI shards, balanced by each test file's seconds in the
// durations table (ci/test-times.json, written by ci/test-times.mjs). Vitest's default split
// hashes paths into equal file counts, so one slow file decides its shard's time.
//
// assignShards puts each file, longest first, on the least-loaded shard (a file missing from
// the table counts as the table's median; ties go by path, so every shard computes the same
// split). TimedSequencer is the root Vitest config's sequencer when `--shard` is given
// (vitest.config.mjs): its shard step keeps this shard's files and its sort runs them longest
// first (CI has no Vitest cache, where the default sorts by file size). A missing or
// unreadable table throws, failing the run.
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BaseSequencer } from "vitest/node";

import { TABLE_FILE } from "./test-times.mjs";

const TABLE = fileURLToPath(new URL(`../${TABLE_FILE}`, import.meta.url));

/** The table's per-file seconds; throws when it is missing or unreadable. */
export function readSeconds(path = TABLE) {
  let table;
  try {
    table = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`test shards: unreadable table ${path}: ${e instanceof Error ? e.message : e}`, {
      cause: e,
    });
  }
  const files = table?.files;
  if (!files || typeof files !== "object" || Object.values(files).some((s) => !Number.isFinite(s)))
    throw new Error(`test shards: unreadable table ${path}: no files of seconds`);
  return /** @type {Record<string, number>} */ (files);
}

/** The median of the table's seconds (0 for an empty table). */
export function median(/** @type {Record<string, number>} */ seconds) {
  const all = Object.values(seconds).sort((a, b) => a - b);
  if (!all.length) return 0;
  const mid = Math.floor(all.length / 2);
  return all.length % 2 ? all[mid] : (all[mid - 1] + all[mid]) / 2;
}

/** A file's seconds: the table's, or its median when the file is missing. */
const timeOf =
  (/** @type {Record<string, number>} */ seconds, /** @type {number} */ fallback) =>
  (/** @type {string} */ f) => (Object.hasOwn(seconds, f) ? seconds[f] : fallback);

/** FILES longest first by SECONDS, ties by path. */
export function longestFirst(/** @type {string[]} */ files, /** @type {Record<string, number>} */ seconds) {
  const time = timeOf(seconds, median(seconds));
  return [...files].sort((a, b) => time(b) - time(a) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * FILES split into COUNT shards by SECONDS: longest first, each to the least-loaded shard
 * (the lowest index on a tie). Each file lands in exactly one shard.
 * @returns {string[][]}
 */
export function assignShards(
  /** @type {string[]} */ files,
  /** @type {Record<string, number>} */ seconds,
  /** @type {number} */ count,
) {
  const time = timeOf(seconds, median(seconds));
  /** @type {string[][]} */
  const shards = Array.from({ length: count }, () => []);
  const loads = Array.from({ length: count }, () => 0);
  for (const file of longestFirst([...new Set(files)], seconds)) {
    const i = loads.indexOf(Math.min(...loads));
    shards[i].push(file);
    loads[i] += time(file);
  }
  return shards;
}

/** A spec's path, repo-relative with forward slashes, as the table keys it. */
const pathOf = (/** @type {string} */ root, /** @type {string} */ moduleId) =>
  relative(root, moduleId).split(sep).join("/");

export class TimedSequencer extends BaseSequencer {
  /** @type {Record<string, number> | undefined} */
  #seconds;
  #table;

  /**
   * @param {import("vitest/node").Vitest} ctx
   * @param {string} [table] the durations table (tests pass a fictional one)
   */
  constructor(ctx, table = TABLE) {
    super(ctx);
    this.#table = table;
  }

  get seconds() {
    return (this.#seconds ??= readSeconds(this.#table));
  }

  /** @param {import("vitest/node").TestSpecification[]} files */
  async shard(files) {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const paths = files.map((f) => pathOf(root, f.moduleId));
    const mine = new Set(assignShards(paths, this.seconds, shard.count)[shard.index - 1]);
    return files.filter((_, i) => mine.has(paths[i]));
  }

  /** @param {import("vitest/node").TestSpecification[]} files */
  async sort(files) {
    const { root, shard } = this.ctx.config;
    if (!shard) return super.sort(files);
    const order = longestFirst(
      files.map((f) => pathOf(root, f.moduleId)),
      this.seconds,
    );
    const rank = new Map(order.map((p, i) => [p, i]));
    return [...files].sort(
      (a, b) =>
        a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder ||
        (rank.get(pathOf(root, a.moduleId)) ?? 0) - (rank.get(pathOf(root, b.moduleId)) ?? 0),
    );
  }
}
