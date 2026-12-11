// The account budgets (RISA-1170): how many lanes one account may run across all its
// projects, one store file written from any configured checkout (`risa fleet budget`).
// Pure: the command reads the store and runs these on the tip's copy in one store write,
// as the ranks do (fleet-records.mjs).
//
//   fleet-budget.json: { v: 1, seq, budgets: [{ id, account, lanes, why, source,
//                        by: { machine, project, session }, at }] }
//
// One budget per account: a set replaces it and keeps its id (`b<n>`). `lanes` is a whole
// number from 1 to MAX_LANES (the dispatcher's highest cap); `why` is never empty; `source`
// is `user`, `opus` or `fable`, and a model source never replaces or drops a `user` budget.
// A budget names an account some digest names (the digest's `account`, `default` without
// one). With a budget, a project's `lanes` rank row reads as its share of the budget.
//
// applyBudget (pure, RISA-1170) is the dispatcher's side: right after the ranks overlay, a
// project's lane cap becomes max(its running lanes, min(its cap, budget - reserved)), where
// reserved sums, over the account's other projects with a fresh digest (under 60 minutes),
// the larger of each one's running lanes and its share. It only lowers: it never raises a
// cap, stops a running lane or changes a row. budgetsNow and digestsNow read the store's
// last fetched copy (no network); RISA_FLEET_BUDGET=off turns the budget off. Once the
// marker lists `digests`, digestsNow reads the hub's rows (hub-records.mjs listRecords)
// and lets its HubDown through: nothing stands in for a down hub.
import { DEFAULT_CAPS, worktreeKind } from "../dispatch/dispatch-pick.mjs";
import { DigestError, STATUS_SUFFIX, digestsFromRows, parseDigest } from "./fleet-digest.mjs";
import { FleetError, MAX_LANES, RECORDS_V, SOURCES } from "./fleet-records.mjs";
import { listRecords } from "../store/hub-records.mjs";

/** The budgets file's store name. */
export const BUDGET_FILE = "fleet-budget.json";

/**
 * @typedef {import("./fleet-asks.mjs").By} By
 * @typedef {{ id: string, account: string, lanes: number, why: string,
 *   source: "user" | "opus" | "fable", by: By, at: string }} Budget
 * @typedef {{ v: 1, seq: number, budgets: Budget[] }} Budgets
 */

const isModel = (/** @type {string} */ source) => source !== "user";

function checkSource(/** @type {unknown} */ source) {
  if (typeof source !== "string" || !SOURCES.includes(source))
    throw new FleetError(
      `unknown source ${JSON.stringify(source ?? null)}: a budget's source is ${SOURCES.join(", ")}`,
    );
}

/**
 * The budgets file's value; an absent file (null) is the empty one. Throws a FleetError
 * naming FILE when the text isn't one JSON object, carries another `v`, or has no list.
 * @param {string | null | undefined} text @param {string} [file]
 * @returns {Budgets}
 */
export function parseBudgets(text, file = BUDGET_FILE) {
  if (text === null || text === undefined) return { v: RECORDS_V, seq: 0, budgets: [] };
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new FleetError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new FleetError(`${file}: must hold one JSON object`);
  if (raw.v !== RECORDS_V)
    throw new FleetError(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${RECORDS_V}`);
  if (!Array.isArray(raw.budgets)) throw new FleetError(`${file}: its budgets must be a list`);
  return { v: RECORDS_V, seq: Number(raw.seq) || 0, budgets: raw.budgets };
}

/** The budgets file's text. @param {Budgets} budgets */
export const renderBudgets = (budgets) => `${JSON.stringify(budgets, null, 2)}\n`;

/** The accounts the DIGESTS name, sorted (`default` for one with none). Pure. */
export const accountsOf = (/** @type {Record<string, Record<string, any>>} */ digests) =>
  [...new Set(Object.values(digests).map((d) => d.account || "default"))].sort();

/**
 * BUDGETS with ACCOUNT's budget set: a new one, or the account's replaced (its id kept).
 * Pure. Throws a FleetError with one line for each refusal: no account, an account no
 * digest names (ACCOUNTS), lanes outside 1 to MAX_LANES, an empty why, an unknown source,
 * a model source over a `user` budget.
 * @param {Budgets} budgets
 * @param {{ account: string, lanes: number, why: string, source: string, by: By, at?: string }} row
 * @param {{ accounts: string[] }} known
 * @returns {{ budgets: Budgets, budget: Budget, replaced: Budget | null }}
 */
export function setBudget(budgets, { account, lanes, why, source, by, at }, { accounts }) {
  if (!account) throw new FleetError("a budget needs an account");
  if (!accounts.includes(account))
    throw new FleetError(
      `no digest names account ${account}${accounts.length ? ` (the digests name ${accounts.join(", ")})` : " (no digest is in the inbox store)"}`,
    );
  if (!(Number.isInteger(lanes) && lanes >= 1 && lanes <= MAX_LANES))
    throw new FleetError(
      `${account}: a budget's lanes is a whole number from 1 to ${MAX_LANES}, not ${lanes}`,
    );
  const text = String(why ?? "").trim();
  if (!text) throw new FleetError(`${account}: a budget needs a why`);
  checkSource(source);
  const old = budgets.budgets.find((b) => b.account === account) ?? null;
  if (old && old.source === "user" && isModel(source))
    throw new FleetError(
      `${old.id} (${account}) was set by the user: a ${source} write can't replace it (the user changes or drops it)`,
    );
  const seq = old ? budgets.seq : budgets.seq + 1;
  /** @type {Budget} */
  const budget = {
    id: old ? old.id : `b${seq}`,
    account,
    lanes,
    why: text,
    source: /** @type {Budget["source"]} */ (source),
    by,
    at: at ?? new Date().toISOString(),
  };
  const list = old ? budgets.budgets.map((b) => (b === old ? budget : b)) : [...budgets.budgets, budget];
  return { budgets: { v: RECORDS_V, seq, budgets: list }, budget, replaced: old };
}

/**
 * BUDGETS without ACCOUNT's budget. Pure. Refused: no budget for it, an unknown source,
 * a model source dropping a `user` budget.
 * @param {Budgets} budgets @param {string} account @param {string} source
 * @returns {{ budgets: Budgets, dropped: Budget }}
 */
export function dropBudget(budgets, account, source) {
  checkSource(source);
  const old = budgets.budgets.find((b) => b.account === account);
  if (!old)
    throw new FleetError(
      `no budget for account ${account}${budgets.budgets.length ? ` (there are budgets for ${budgets.budgets.map((b) => b.account).join(", ")})` : " (there are none)"}`,
    );
  if (old.source === "user" && isModel(source))
    throw new FleetError(
      `${old.id} (${account}) was set by the user: a ${source} drop can't remove it (the user changes or drops it)`,
    );
  return { budgets: { ...budgets, budgets: budgets.budgets.filter((b) => b !== old) }, dropped: old };
}

/**
 * ACCOUNT's projects from the DIGESTS, by name: each one's share (its `lanes` rank row in
 * RANKS, or null) and its running lanes. Pure.
 * @param {string} account @param {Record<string, Record<string, any>>} digests
 * @param {import("./fleet-records.mjs").Ranks | null | undefined} ranks
 * @returns {{ project: string, machine: string | null, share: number | null, running: number }[]}
 */
export function sharesOf(account, digests, ranks) {
  return Object.keys(digests)
    .filter((p) => (digests[p].account || "default") === account)
    .sort()
    .map((project) => {
      const row = ranks?.ranks.find((r) => r.project === project && r.topic === null);
      const d = digests[project];
      return {
        project,
        machine: d.machine ?? null,
        share: typeof row?.lanes === "number" ? row.lanes : null,
        running: (d.lanes?.running ?? []).length,
      };
    });
}

/** A budget's head: "b1 personal: 4 lanes (user)". */
export const budgetHead = (/** @type {Budget} */ b) =>
  `${b.id} ${b.account}: ${b.lanes} lane${b.lanes === 1 ? "" : "s"} (${b.source})`;

/** The shares' text: "bakery share 2, running 1; orchard no share, running 0". */
export const sharesText = (/** @type {ReturnType<typeof sharesOf>} */ shares) =>
  shares.length
    ? shares
        .map(
          (s) => `${s.project} ${s.share === null ? "no share" : `share ${s.share}`}, running ${s.running}`,
        )
        .join("; ")
    : "no project's digest names it";

/**
 * The budgets a model set, newest first (for **Decided for you**). Pure.
 * @param {Budgets} budgets
 * @returns {Budget[]}
 */
export const modelBudgets = (budgets) =>
  budgets.budgets.filter((b) => isModel(b.source)).sort((a, b) => String(b.at).localeCompare(String(a.at)));

/** A digest older than this is left out of the budget (two heartbeats). */
export const DIGEST_FRESH_MS = 60 * 60_000;

const lanesText = (/** @type {number} */ n) => `${n} lane${n === 1 ? "" : "s"}`;

/**
 * FACTS with ACCOUNT's budget applied to PROJECT's lane cap. Pure: FACTS is never changed,
 * and only `caps` is ever replaced (a copy). With no budget for ACCOUNT, FACTS as given.
 * DIGESTS: the store's, by project; RANKS: for the other projects' shares. NOTES: one line
 * per effect (a stale digest left out, the cap lowered).
 * @template {import("../dispatch/dispatch-pick.mjs").PickFacts} F
 * @param {F} facts
 * @param {{ project: string, account: string, budgets: Budgets | null | undefined,
 *   digests: Record<string, Record<string, any>>,
 *   ranks?: import("./fleet-records.mjs").Ranks | null, now: number }} opts
 * @returns {{ facts: F, notes: string[] }}
 */
export function applyBudget(facts, { project, account, budgets, digests, ranks, now }) {
  const budget = budgets?.budgets.find((b) => b.account === account);
  if (!budget) return { facts, notes: [] };
  const name = `budget ${budget.id} (${budget.source})`;
  /** @type {string[]} */
  const notes = [];
  let reserved = 0;
  for (const other of Object.keys(digests).sort()) {
    const d = digests[other];
    if (other === project || (d.account || "default") !== account) continue;
    const age = now - Date.parse(d.at);
    if (!(age < DIGEST_FRESH_MS)) {
      notes.push(
        `${name} leaves out ${other}'s digest: ${Number.isFinite(age) ? `${Math.floor(age / 60_000)} minutes old` : "no time"}`,
      );
      continue;
    }
    const row = ranks?.ranks.find((r) => r.project === other && r.topic === null);
    const share = typeof row?.lanes === "number" ? row.lanes : 0;
    reserved += Math.max((d.lanes?.running ?? []).length, share);
  }
  // Running here as the pick counts it: a prd/ worktree or a running row.
  const running = new Set([
    ...(facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" ? [k.topic] : [];
    }),
    ...(facts.rows ?? []).filter((r) => r.state === "running").map((r) => r.topic),
  ]).size;
  const own = facts.caps?.prds ?? DEFAULT_CAPS.prds;
  const cap = Math.max(running, Math.min(own, budget.lanes - reserved));
  if (cap >= own) return { facts, notes };
  const floor = cap === running && budget.lanes - reserved < running ? `, the ${running} it runs` : "";
  notes.push(
    `${name} caps ${project} at ${lanesText(cap)}${floor}: ${account} reserves ${reserved} of ${budget.lanes} elsewhere`,
  );
  return { facts: { ...facts, caps: { ...DEFAULT_CAPS, ...facts.caps, prds: cap } }, notes };
}

/**
 * The budgets from the store's last fetched copy (no fetch); null with RISA_FLEET_BUDGET=off
 * or no budgets file. Throws a FleetError naming the file when it can't be read.
 * @param {{ store: { read: (file: string, opts?: { fetch?: boolean }) => string | null },
 *   env?: NodeJS.ProcessEnv }} opts
 * @returns {Budgets | null}
 */
export function budgetsNow({ store, env = process.env }) {
  if (env.RISA_FLEET_BUDGET === "off") return null;
  const text = store.read(BUDGET_FILE, { fetch: false });
  if (text === null || text === undefined) return null;
  return parseBudgets(text);
}

/**
 * The digests by project, as fleet.mjs fleetOf reads them: the hub's rows when the store's
 * marker lists `digests` (a HubDown thrown, never a stand-in), else the store's last fetched
 * copy (no fetch). A digest that doesn't read is left out. HUB, ENV and LOG go to
 * listRecords (its defaults when absent).
 * @param {{ store: { names: (opts?: { fetch?: boolean }) => string[],
 *   read: (file: string, opts?: { fetch?: boolean }) => string | null },
 *   hub?: (op: string, args?: any) => any, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} opts
 * @returns {Record<string, import("./fleet-digest.mjs").Digest>}
 */
export function digestsNow({ store, hub, env, log }) {
  const listed = listRecords({ store, markerKind: "digests", kind: "digest", hub, env, log });
  if (!("backend" in listed)) return digestsFromRows(listed.rows).digests;
  /** @type {Record<string, import("./fleet-digest.mjs").Digest>} */
  const out = {};
  for (const file of store.names({ fetch: false }).filter((n) => n.endsWith(STATUS_SUFFIX))) {
    const text = store.read(file, { fetch: false });
    if (text === null) continue;
    try {
      out[file.slice(0, -STATUS_SUFFIX.length)] = parseDigest(text, file);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
    }
  }
  return out;
}
