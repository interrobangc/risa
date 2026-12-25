// The account budgets (RISA-1170): how many lanes one account may run across all its
// projects, one store file written from any configured checkout (`risa fleet budget`).
// setBudgetIn and dropBudgetIn make one store write each, the edit run on the tip's copy, as
// the ranks' do (the backlog's); the rest is pure.
//
//   fleet-budget.json: { v: 1, seq, budgets: [{ id, account, lanes, why, source,
//                        by: { machine, project, session }, at }] }
//
// One budget per account: a set replaces it and keeps its id (`b<n>`). `lanes` is a whole
// number from 1 to MAX_ROW_LANES (the dispatcher's highest cap); `why` is never empty; `source`
// is `user`, `opus` or `fable`, and a model source never replaces or drops a `user` budget.
// A budget names an account some digest names (the digest's `account`, `default` without
// one). With a budget, a project's `lanes` rank row reads as its share of the budget.
//
// applyBudget (pure, RISA-1170) is the dispatcher's side: right after the ranks overlay, a
// project's lane cap becomes max(its running lanes, min(its cap, budget - reserved)), where
// reserved sums, over the account's other projects with a fresh digest (under 60 minutes),
// the larger of each one's running lanes and its share. It only lowers: it never raises a
// cap, stops a running lane or changes a row. budgetsNow reads the store's
// last fetched copy (no network); RISA_FLEET_BUDGET=off turns the budget off.
import type { Ranks } from "../../backlog/door.ts";
import type { By } from "../shared/written-by.ts";
import type { PickFacts } from "./pick-facts.ts";
import type { Claim, Claims } from "./claim-rules.ts";
import { BUDGET_FILE, DEFAULT_CAPS, MAX_ROW_LANES, worktreeKind } from "./caps.ts";
import { FleetError, RECORDS_V, SOURCES } from "./ledger.ts";

export type Budget = {
  id: string;
  account: string;
  lanes: number;
  why: string;
  source: "user" | "opus" | "fable";
  by: By;
  at: string;
};
export type Budgets = { v: 1; seq: number; budgets: Budget[] };
type Digests = Record<string, Record<string, any>>;

const isModel = (source: string) => source !== "user";

function checkSource(source: unknown) {
  if (typeof source !== "string" || !SOURCES.includes(source))
    throw new FleetError(
      `unknown source ${JSON.stringify(source ?? null)}: a budget's source is ${SOURCES.join(", ")}`,
    );
}

/**
 * The budgets file's value; an absent file (null) is the empty one. Throws a FleetError
 * naming FILE when the text isn't one JSON object, carries another `v`, or has no list.
 */
export function parseBudgets(text: string | null | undefined, file: string = BUDGET_FILE): Budgets {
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

/** The budgets file's text. */
export const renderBudgets = (budgets: Budgets) => `${JSON.stringify(budgets, null, 2)}\n`;

/** The accounts the DIGESTS name, sorted (`default` for one with none). Pure. */
export const accountsOf = (digests: Digests) =>
  [...new Set(Object.values(digests).map((d) => d.account || "default"))].sort();

/**
 * BUDGETS with ACCOUNT's budget set: a new one, or the account's replaced (its id kept).
 * Pure. Throws a FleetError with one line for each refusal: no account, an account no
 * digest names (ACCOUNTS), lanes outside 1 to MAX_ROW_LANES, an empty why, an unknown source,
 * a model source over a `user` budget.
 */
export function setBudget(
  budgets: Budgets,
  {
    account,
    lanes,
    why,
    source,
    by,
    at,
  }: { account: string; lanes: number; why: string; source: string; by: By; at?: string },
  { accounts }: { accounts: string[] },
): { budgets: Budgets; budget: Budget; replaced: Budget | null } {
  if (!account) throw new FleetError("a budget needs an account");
  if (!accounts.includes(account))
    throw new FleetError(
      `no digest names account ${account}${accounts.length ? ` (the digests name ${accounts.join(", ")})` : " (no digest is in the inbox store)"}`,
    );
  if (!(Number.isInteger(lanes) && lanes >= 1 && lanes <= MAX_ROW_LANES))
    throw new FleetError(
      `${account}: a budget's lanes is a whole number from 1 to ${MAX_ROW_LANES}, not ${lanes}`,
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
  const budget: Budget = {
    id: old ? old.id : `b${seq}`,
    account,
    lanes,
    why: text,
    source: source as Budget["source"],
    by,
    at: at ?? new Date().toISOString(),
  };
  const list = old ? budgets.budgets.map((b) => (b === old ? budget : b)) : [...budgets.budgets, budget];
  return { budgets: { v: RECORDS_V, seq, budgets: list }, budget, replaced: old };
}

/**
 * BUDGETS without ACCOUNT's budget. Pure. Refused: no budget for it, an unknown source,
 * a model source dropping a `user` budget.
 */
export function dropBudget(
  budgets: Budgets,
  account: string,
  source: string,
): { budgets: Budgets; dropped: Budget } {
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

type WriteStore = {
  write: (
    file: string,
    edit: (text: string | null) => string,
    message: string,
    opts?: { log?: (line: string) => void },
  ) => unknown;
};

/** setBudget in one store write, its time the write's: the budget set, and the one it replaced. */
export function setBudgetIn(
  store: WriteStore,
  row: Omit<Parameters<typeof setBudget>[1], "at">,
  known: { accounts: string[] },
): { budget: Budget; replaced: Budget | null } {
  let got: ReturnType<typeof setBudget> | null = null;
  store.write(
    BUDGET_FILE,
    (text) => {
      got = setBudget(parseBudgets(text), { ...row, at: new Date().toISOString() }, known);
      return renderBudgets(got.budgets);
    },
    `fleet: budget ${row.account} ${row.lanes} (${row.source}) from ${row.by.machine}`,
    { log: () => {} },
  );
  const { budget, replaced } = got as unknown as ReturnType<typeof setBudget>;
  return { budget, replaced };
}

/** dropBudget in one store write from BY's machine: the budget dropped. */
export function dropBudgetIn(store: WriteStore, account: string, source: string, by: By): Budget {
  let dropped: Budget | null = null;
  store.write(
    BUDGET_FILE,
    (text) => {
      const r = dropBudget(parseBudgets(text), account, source);
      dropped = r.dropped;
      return renderBudgets(r.budgets);
    },
    `fleet: drop budget ${account} from ${by.machine}`,
    { log: () => {} },
  );
  return dropped as unknown as Budget;
}

/**
 * ACCOUNT's projects from the DIGESTS, by name: each one's share (its `lanes` rank row in
 * RANKS, or null) and its running lanes. Pure.
 */
export function sharesOf(
  account: string,
  digests: Digests,
  ranks: Ranks | null | undefined,
): { project: string; machine: string | null; share: number | null; running: number }[] {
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
export const budgetHead = (b: Budget) =>
  `${b.id} ${b.account}: ${b.lanes} lane${b.lanes === 1 ? "" : "s"} (${b.source})`;

/** The shares' text: "bakery share 2, running 1; orchard no share, running 0". */
export const sharesText = (shares: ReturnType<typeof sharesOf>) =>
  shares.length
    ? shares
        .map(
          (s) => `${s.project} ${s.share === null ? "no share" : `share ${s.share}`}, running ${s.running}`,
        )
        .join("; ")
    : "no project's digest names it";

/**
 * The budgets a model set, newest first (for **Decided for you**). Pure.
 */
export const modelBudgets = (budgets: Budgets): Budget[] =>
  budgets.budgets.filter((b) => isModel(b.source)).sort((a, b) => String(b.at).localeCompare(String(a.at)));

/** A digest older than this is left out of the budget (two heartbeats). */
export const DIGEST_FRESH_MS = 60 * 60_000;

const lanesText = (n: number) => `${n} lane${n === 1 ? "" : "s"}`;

/**
 * FACTS with ACCOUNT's budget applied to PROJECT's lane cap. Pure: FACTS is never changed,
 * and only `caps` is ever replaced (a copy). With no budget for ACCOUNT, FACTS as given.
 * DIGESTS: the store's, by project; RANKS: for the other projects' shares. NOTES: one line
 * per effect (a stale digest left out, the cap lowered).
 */
export function applyBudget<F extends PickFacts>(
  facts: F,
  {
    project,
    account,
    budgets,
    digests,
    ranks,
    now,
  }: {
    project: string;
    account: string;
    budgets: Budgets | null | undefined;
    digests: Digests;
    ranks?: Ranks | null;
    now: number;
  },
): { facts: F; notes: string[] } {
  const budget = budgets?.budgets.find((b) => b.account === account);
  if (!budget) return { facts, notes: [] };
  const name = `budget ${budget.id} (${budget.source})`;
  const notes: string[] = [];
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
 * Whether OURS, a claim just written, is one too many for its account's budget (RISA-1782): the account has
 * a budget, the running claims on it across every machine number more than its lanes, and OURS is among
 * the newest beyond it (by `at`, then project and topic). Two machines that claim at once both read the
 * same order, so only the later one drops its claim. An account with no budget never is. Pure.
 */
export function overBudget(
  claims: Claims | null | undefined,
  ours: Pick<Claim, "project" | "topic" | "account">,
  budgets: Budgets | null | undefined,
): boolean {
  const budget = ours.account ? budgets?.budgets.find((b) => b.account === ours.account) : null;
  if (!budget) return false;
  const on = (claims?.claims ?? [])
    .filter((c) => c.state === "running" && c.account === ours.account)
    .sort(
      (a, b) =>
        String(a.at).localeCompare(String(b.at)) ||
        a.project.localeCompare(b.project) ||
        a.topic.localeCompare(b.topic),
    );
  const i = on.findIndex((c) => c.project === ours.project && c.topic === ours.topic);
  return i >= budget.lanes;
}

/**
 * The budgets from the store's last fetched copy (no fetch); null with RISA_FLEET_BUDGET=off
 * or no budgets file. Throws a FleetError naming the file when it can't be read.
 */
export function budgetsNow({
  store,
  env = process.env,
}: {
  store: { read: (file: string, opts?: { fetch?: boolean }) => string | null };
  env?: NodeJS.ProcessEnv;
}): Budgets | null {
  if (env.RISA_FLEET_BUDGET === "off") return null;
  const text = store.read(BUDGET_FILE, { fetch: false });
  if (text === null || text === undefined) return null;
  return parseBudgets(text);
}
