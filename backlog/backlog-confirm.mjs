// The move's confirm (fleet-backlog slice 7): what backlog-to-hub.mjs's move and
// backlog-home.mjs's first write after an interrupted move share. A confirm names the
// switch's snapshot (its two files' hashes); the hub answers stale while its rows are
// another import's, and the confirm imports the tip's frozen files again (checked against
// the switch's hashes, then byte for byte) and confirms again.
//
// Loaded by backlog-home.mjs as it loads, so it imports no module with a top-level await
// (inbox-store.mjs, config.mjs) and loads backlog-rows.mjs (whose format.mjs reads the
// project's config as it loads) only on first use.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
/** @returns {typeof import("./backlog-rows.mjs")} */
const rowsModule = () => require("./backlog-rows.mjs");

/** @typedef {(op: string, args?: any) => any} Hub */

/** A refusal: the move stops, nothing more written. */
export class MoveRefused extends Error {}

/** How many times a confirm the hub answers stale imports again before it gives up. */
const CONFIRM_TRIES = 3;

/** A text's sha256 (backlog-frozen.mjs hashOf), null for none. @param {string | null} text */
const sha = (text) => (text === null ? null : createHash("sha256").update(text).digest("hex"));

/**
 * The snapshot a switch names, as the hub stores an import's (backlog.import, .confirm,
 * .write): its two files' hashes; undefined for a switch with no backlog hash.
 * @param {{ backlog?: unknown, archive?: unknown } | null | undefined} sw
 */
export const snapshotOf = (sw) =>
  typeof sw?.backlog === "string" ? JSON.stringify([sw.backlog, sw.archive ?? null]) : undefined;

/**
 * backlog.read's answer as backlog-rows.mjs's rows (an unset field "", a list []).
 * @param {any} r @returns {import("./backlog-rows.mjs").Rows}
 */
export const rowsOf = (r) => ({
  items: r.items.map((/** @type {any} */ x) => ({
    .../** @type {any} */ (Object.fromEntries(rowsModule().ITEM_COLUMNS.map((c) => [c, x[c] ?? ""]))),
    n: x.n,
    archived: Boolean(x.archived),
  })),
  topics: r.topics.map((/** @type {any} */ t) => ({
    topic: t.topic,
    flags: t.flags ?? [],
    held: t.held ?? null,
    after: t.after ?? [],
    hot: t.hot ?? [],
    notes: t.notes ?? "",
    review: t.review ?? null,
    pos: t.pos,
    archived: Boolean(t.archived),
  })),
  preamble: r.preamble ?? "",
  archivePreamble: r.archivePreamble ?? null,
});

/**
 * The first item or topic where the hub's read-back rows differ from the copied ones.
 * @param {import("./backlog-rows.mjs").Rows} copied @param {import("./backlog-rows.mjs").Rows} back
 */
function firstDiffering(copied, back) {
  const d = rowsModule().changes(copied, back);
  if (d.put.length) return d.put[0].id;
  if (d.drop.length) return copied.items.find((r) => r.n === d.drop[0])?.id ?? `item ${d.drop[0]}`;
  if (d.topics) {
    const key = (/** @type {any} */ t) => JSON.stringify(t);
    const was = new Set(copied.topics.map(key));
    return (
      d.topics.find((t) => !was.has(key(t)))?.topic ??
      copied.topics.find((t) => !d.topics?.some((u) => key(u) === key(t)))?.topic ??
      "the topic table"
    );
  }
  return "the preamble";
}

/**
 * Import TEXTS as PROJECT's rows with SNAPSHOT, read them back and compare them byte for
 * byte: the counts, or Refused naming the first item or topic that differs. A live project
 * is refused unless LIVE_OK (a confirm's repair: the rows are already live, nothing to do).
 * @param {Hub} call @param {string} project
 * @param {import("./backlog-rows.mjs").Texts} texts @param {string | undefined} snapshot
 * @returns {{ items: number, archived: number, topics: number } | null} null: already live
 */
export function importChecked(call, project, texts, snapshot, liveOk = false) {
  const { toRows, toTexts } = rowsModule();
  const copied = toRows(texts);
  const r = call("backlog.import", { project, ...copied, ...(snapshot ? { snapshot } : {}) });
  if (r?.live) {
    if (liveOk) return null;
    throw new MoveRefused(`the hub already holds a live backlog for ${project}`);
  }
  const read = call("backlog.read", { project, archived: true });
  if (!read) throw new MoveRefused(`the hub holds no backlog for ${project} after the import`);
  const back = rowsOf(read);
  const out = toTexts(back);
  if (out.backlog !== texts.backlog || out.archive !== texts.archive)
    throw new MoveRefused(
      `the hub's copy differs from the store's files (first at ${firstDiffering(copied, back)}); nothing is live`,
    );
  return {
    items: copied.items.filter((x) => !x.archived).length,
    archived: copied.items.filter((x) => x.archived).length,
    topics: copied.topics.length,
  };
}

/**
 * Confirm PROJECT live over SNAPSHOT (the switch's hashes). A stale answer (the rows are
 * another import's) imports FROZEN() (the tip's frozen files, which must hash to the
 * switch's) again, checked, and confirms again.
 * @param {Hub} call @param {string} project @param {string | undefined} snapshot
 * @param {() => { backlog: string | null, archive: string | null }} frozen
 */
export function confirmMove(call, project, snapshot, frozen) {
  for (let tries = 1; ; tries++) {
    const r = call("backlog.confirm", { project, ...(snapshot ? { snapshot } : {}) });
    if (!r?.stale) return;
    if (tries > CONFIRM_TRIES)
      throw new MoveRefused(`the hub's rows for ${project} kept changing under the confirm; run it again`);
    const texts = frozen();
    if (
      texts.backlog == null ||
      snapshotOf({ backlog: sha(texts.backlog), archive: sha(texts.archive) }) !== snapshot
    )
      throw new MoveRefused(
        `the hub's rows for ${project} aren't the switch's and the frozen files changed since the move: apply them by hand, then risa backlog to-hub --refreeze`,
      );
    importChecked(call, project, /** @type {import("./backlog-rows.mjs").Texts} */ (texts), snapshot, true);
  }
}
