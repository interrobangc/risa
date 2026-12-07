// When a blocked item's wait is met: the one module that knows (backlog-blocked). Pure:
// it reads the items and digests it is given, never git, a store or a config.
//
//   waitState(waits, { own, digests, prefix })   { state, seen } for one waits-on id
//   unblockPlan(items, ctx)                       every blocked item's state; the ones to
//                                                 flip to triaged, each with its note
//
// An own-project id (PREFIX is this project's) reads OWN, the project's items, archive
// included, with derived statuses: landed, staging or live is `met`, dropped `dropped`,
// another status `open`; an id that isn't there is `unknown`. Another project's id reads
// the fleet digest whose `items.prefix` matches: its open row's status (landed or staging:
// `met`; dropped: `dropped`; else `open`); absent from a full open list with a number at
// or below the digest's `items.max`: `met`, seen `finished` (live or dropped there: the
// note says finished, never landed). No digest for the prefix, one without `prefix` or
// `max`, an absent id above `max`, or a list emptied or shortened for size: `unknown`,
// which never unblocks. A digest with only its titles cut still lists every open row.

/** @typedef {"met" | "dropped" | "open" | "unknown"} WaitStateName */
/** @typedef {{ state: WaitStateName, seen: string | null }} WaitState */
/**
 * @typedef {{ own: { id: string, status: string }[], digests?: Record<string, any> | any[] | null,
 *   prefix?: string | null }} WaitContext
 */

/** An own item's or a digest row's status that meets a wait. */
const MET = ["landed", "staging", "live"];

/** A digest's or config's id prefix, "RISA-" or "RISA", as "RISA"; anything else null. @param {unknown} p */
export const prefixOf = (p) => (typeof p === "string" && p ? p.replace(/-$/, "").toUpperCase() : null);

/** "RC-11" → { prefix: "RC", n: 11 }, or null. @param {string} id */
const split = (id) => {
  const m = /^([A-Z][A-Z0-9]*)-(\d+)$/i.exec(id.trim());
  return m ? { prefix: m[1].toUpperCase(), n: Number(m[2]) } : null;
};

/** @param {string} status @returns {WaitState} */
const fromStatus = (status) => ({
  state: MET.includes(status) ? "met" : status === "dropped" ? "dropped" : "open",
  seen: status,
});

/** @type {WaitState} */
const UNKNOWN = { state: "unknown", seen: null };

/**
 * The state of the wait on WAITS.
 * @param {string} waits @param {WaitContext} ctx
 * @returns {WaitState}
 */
export function waitState(waits, { own, digests, prefix = null }) {
  const id = split(waits ?? "");
  if (!id) return UNKNOWN;
  const key = `${id.prefix}-${id.n}`;
  const mine = own.find((i) => i.id.toUpperCase() === key);
  if (mine) return fromStatus(mine.status);
  if (id.prefix === prefixOf(prefix)) return UNKNOWN;
  const all = Array.isArray(digests) ? digests : Object.values(digests ?? {});
  const d = all.find((x) => prefixOf(x?.items?.prefix) === id.prefix);
  const items = d?.items;
  if (!items || typeof items.max !== "number" || !Array.isArray(items.list)) return UNKNOWN;
  const row = items.list.find((/** @type {any} */ r) => String(r?.id ?? "").toUpperCase() === key);
  if (row) return fromStatus(String(row.status ?? ""));
  // An absent id reads as finished only from a full list: one emptied or shortened for
  // size can't say the id isn't open.
  const total = Object.values(items.counts ?? {}).reduce(
    (/** @type {number} */ s, /** @type {any} */ n) => s + (typeof n === "number" ? n : 0),
    0,
  );
  if (items.list.length < total) return UNKNOWN;
  if (!items.list.length && Array.isArray(d.cut) && d.cut.includes("items")) return UNKNOWN;
  if (id.n > items.max) return UNKNOWN;
  return { state: "met", seen: "finished" };
}

/** The note a flipped item gets. @param {string} waits @param {WaitState} s */
export function unblockNote(waits, s) {
  if (s.state === "dropped") return `unblocked: ${waits} was dropped`;
  if (s.seen === "finished") return `unblocked: ${waits} finished in its project`;
  if (s.seen === "staging") return `unblocked: ${waits} reached staging`;
  if (s.seen === "live") return `unblocked: ${waits} is live`;
  return `unblocked: ${waits} landed`;
}

/**
 * @typedef {{ id: string, waits: string, state: WaitStateName, seen: string | null,
 *   flip: boolean, note: string | null }} Resolved
 */

/**
 * Every blocked item of ITEMS with its wait's state; `flip` the met and dropped ones,
 * each with its note.
 * @param {{ id: string, status: string, waits?: string }[]} items @param {WaitContext} ctx
 * @returns {{ items: Resolved[], flips: Resolved[] }}
 */
export function unblockPlan(items, ctx) {
  const resolved = items
    .filter((i) => i.status === "blocked" && i.waits)
    .map((i) => {
      const waits = /** @type {string} */ (i.waits);
      const s = waitState(waits, ctx);
      const flip = s.state === "met" || s.state === "dropped";
      return { id: i.id, waits, ...s, flip, note: flip ? unblockNote(waits, s) : null };
    });
  return { items: resolved, flips: resolved.filter((r) => r.flip) };
}

/**
 * Whether WAITS names another project's item (not PREFIX's); an ask's or a message's id
 * (`a<n>`, `m<n>`) names none.
 * @param {string} waits @param {string | null} prefix
 */
export const crossProject = (waits, prefix) =>
  !/^[am]\d+$/i.test(waits.trim()) && split(waits)?.prefix !== prefixOf(prefix);
