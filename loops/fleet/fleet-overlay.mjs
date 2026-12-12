// The overlay (RISA-794): a project's ranks (fleet-ranks.json, fleet-records.mjs) applied
// to the facts the dispatcher's pick reads, on the machine that holds the project's home.
// The pick itself is not changed: only its facts are.
//
//   Order: topic rows with an `order` come first, by it; the rest keep the table's order.
//   Hold:  a held topic row, or every row under a held project row, that is planned,
//          to-write or replan reads as `hold`, its reason naming the rank (a topic's `no
//          hold` exempts it from its project's). A running topic (a `running` row, or a
//          prd/ worktree) is left alone.
//   Lanes: the lane cap becomes the lower of the dispatcher's own and the rank's.
//
// Other projects' ranks and ranks whose topic isn't in the facts (closed) are ignored. One
// note per effect: `rank r4 (opus) holds flavor-3: <why>`. The tick reads the ranks from the
// store's last fetched copy (ranksNow: no network); RISA_FLEET_RANKS=off turns it off.

import { DEFAULT_CAPS, worktreeKind } from "../dispatch/dispatch-pick.mjs";
import { RANKS_FILE, parseRanks } from "./fleet-records.mjs";

/** The states a hold rank turns into `hold`: the ones a pick could start or plan. */
const HOLDABLE = new Set(["planned", "to-write", "replan"]);

/**
 * @typedef {import("./fleet-records.mjs").Rank} Rank
 * @typedef {import("./fleet-records.mjs").Ranks} Ranks
 * @typedef {import("../dispatch/dispatch-pick.mjs").PickFacts} PickFacts
 */

/** `rank r4 (opus)`. @param {Rank} r */
const nameOf = (r) => `rank ${r.id} (${r.source})`;

/**
 * FACTS with PROJECT's RANKS applied: the order, the holds and a lower lane cap. Pure: the
 * rows and caps it changes are copies, and FACTS is never changed. NOTES: one line per effect.
 * @template {PickFacts} F
 * @param {F} facts @param {Ranks | Rank[] | null | undefined} ranks @param {string} project
 * @returns {{ facts: F, notes: string[] }}
 */
export function applyRanks(facts, ranks, project) {
  const list = (Array.isArray(ranks) ? ranks : (ranks?.ranks ?? [])).filter((r) => r.project === project);
  const rows = facts.rows ?? [];
  const topics = new Set(rows.map((r) => r.topic));
  const live = list.filter((r) => r.topic === null || topics.has(r.topic));
  if (!live.length) return { facts, notes: [] };
  /** @type {string[]} */
  const notes = [];

  // Order: the ordered topic rows first, by their rank's order; the rest as the table has them.
  const orderOf = new Map(
    live.filter((r) => r.topic !== null && typeof r.order === "number").map((r) => [r.topic, r]),
  );
  const ordered = rows
    .filter((r) => orderOf.has(r.topic))
    .sort(
      (a, b) =>
        /** @type {number} */ (orderOf.get(a.topic)?.order) -
        /** @type {number} */ (orderOf.get(b.topic)?.order),
    );
  for (const r of ordered) {
    const k = /** @type {Rank} */ (orderOf.get(r.topic));
    notes.push(`${nameOf(k)} orders ${r.topic} at ${k.order}: ${k.why}`);
  }
  let next = [...ordered, ...rows.filter((r) => !orderOf.has(r.topic))];

  // Hold: a topic's own rank, else its project's; never a running topic.
  const running = new Set([
    ...rows.filter((r) => r.state === "running").map((r) => r.topic),
    ...(facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" ? [k.topic] : [];
    }),
  ]);
  const projectRow = live.find((r) => r.topic === null) ?? null;
  next = next.map((row) => {
    // A topic's `no hold` (hold false) exempts it from its project's hold.
    const own = live.find((r) => r.topic === row.topic && typeof r.hold === "boolean");
    const k = own ? (own.hold ? own : null) : projectRow?.hold === true ? projectRow : null;
    if (!k || !HOLDABLE.has(row.state) || running.has(row.topic)) return row;
    notes.push(`${nameOf(k)} holds ${row.topic}: ${k.why}`);
    return {
      ...row,
      state: "hold",
      held: { date: String(k.at ?? "").slice(0, 10), why: `fleet ${nameOf(k)}: ${k.why}` },
    };
  });

  // Lanes: the lower of the dispatcher's cap and the rank's.
  let caps = facts.caps;
  const own = facts.caps?.prds ?? DEFAULT_CAPS.prds;
  if (projectRow && typeof projectRow.lanes === "number" && projectRow.lanes < own) {
    caps = { ...facts.caps, prds: projectRow.lanes };
    notes.push(
      `${nameOf(projectRow)} caps ${project} at ${projectRow.lanes} lane${projectRow.lanes === 1 ? "" : "s"} (the dispatcher's is ${own}): ${projectRow.why}`,
    );
  }

  return { facts: { ...facts, rows: next, ...(caps === facts.caps ? {} : { caps }) }, notes };
}

/**
 * The ranks from the store's last fetched copy (no fetch); null with RISA_FLEET_RANKS=off
 * or no ranks file. Throws a FleetError naming the file when it can't be read.
 * @param {{ store: { read: (file: string, opts?: { fetch?: boolean }) => string | null },
 *   env?: NodeJS.ProcessEnv }} opts
 * @returns {Ranks | null}
 */
export function ranksNow({ store, env = process.env }) {
  if (env.RISA_FLEET_RANKS === "off") return null;
  const text = store.read(RANKS_FILE, { fetch: false });
  if (text === null || text === undefined) return null;
  return parseRanks(text);
}
