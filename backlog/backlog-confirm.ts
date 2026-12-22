// The move's confirm (fleet-backlog slice 7): what backlog-to-hub.ts's move and
// backlog-home.ts's first write after an interrupted move share. A confirm names the
// switch's snapshot (its two files' hashes); the hub answers stale while its rows are
// another import's, and the confirm imports the tip's frozen files again (checked against
// the switch's hashes, then byte for byte) and confirms again.
//
// Loaded by backlog-home.ts as it loads, so it imports no module with a top-level await
// (private-store-write.ts, config.ts) and loads backlog-rows.ts only on first use.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { Form } from "./form.ts";
import type { Rows, Texts } from "./backlog-rows.ts";

const require = createRequire(import.meta.url);
const rowsModule = (): typeof import("./backlog-rows.ts") => require("./backlog-rows.ts");

export type Hub = (op: string, args?: any) => any;

/** A refusal: the move stops, nothing more written. */
export class MoveRefused extends Error {}

/** How many times a confirm the hub answers stale imports again before it gives up. */
const CONFIRM_TRIES = 3;

/** A text's sha256 (backlog-frozen.ts hashOf), null for none. */
const sha = (text: string | null) => (text === null ? null : createHash("sha256").update(text).digest("hex"));

/**
 * The snapshot a switch names, as the hub stores an import's (backlog.import, .confirm,
 * .write): its two files' hashes; undefined for a switch with no backlog hash.
 */
export const snapshotOf = (sw: { backlog?: unknown; archive?: unknown } | null | undefined) =>
  typeof sw?.backlog === "string" ? JSON.stringify([sw.backlog, sw.archive ?? null]) : undefined;

/**
 * backlog.read's answer as backlog-rows.ts's rows (an unset field "", a list []).
 */
export const rowsOf = (r: any): Rows => ({
  items: r.items.map((x: any) => ({
    ...(Object.fromEntries(rowsModule().ITEM_COLUMNS.map((c) => [c, x[c] ?? ""])) as any),
    n: x.n,
    archived: Boolean(x.archived),
  })),
  topics: r.topics.map((t: any) => ({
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
 */
function firstDiffering(copied: Rows, back: Rows) {
  const d = rowsModule().changes(copied, back);
  if (d.put.length) return d.put[0].id;
  if (d.drop.length) return copied.items.find((r) => r.n === d.drop[0])?.id ?? `item ${d.drop[0]}`;
  if (d.topics) {
    const key = (t: unknown) => JSON.stringify(t);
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
 * Returns null when already live.
 */
export function importChecked(
  form: Form,
  call: Hub,
  project: string,
  texts: Texts,
  snapshot: string | undefined,
  liveOk = false,
): { items: number; archived: number; topics: number } | null {
  const { toRows, toTexts } = rowsModule();
  const copied = toRows(form, texts);
  const r = call("backlog.import", { project, ...copied, ...(snapshot ? { snapshot } : {}) });
  if (r?.live) {
    if (liveOk) return null;
    throw new MoveRefused(`the hub already holds a live backlog for ${project}`);
  }
  const read = call("backlog.read", { project, archived: true });
  if (!read) throw new MoveRefused(`the hub holds no backlog for ${project} after the import`);
  const back = rowsOf(read);
  const out = toTexts(form, back);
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
 */
export function confirmMove(
  form: Form,
  call: Hub,
  project: string,
  snapshot: string | undefined,
  frozen: () => { backlog: string | null; archive: string | null },
) {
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
    importChecked(form, call, project, texts as Texts, snapshot, true);
  }
}
