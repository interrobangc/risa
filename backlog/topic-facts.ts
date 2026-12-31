// The topics as the project stands: their rows with the states worked out from git, the worktrees,
// the items and what the caller hands in; which topic takes waiting work; the areas a topic claims;
// and a done topic's sweep. The table itself is topics.ts's.
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import * as reg from "./topics.ts";
import * as checks from "./topic-checks.ts";
import * as listing from "./topic-rows.ts";
import { MAP_PATH, storeNameOf } from "../loops/config/config.ts";
import { claimsArea } from "../loops/shared/area-claim.ts";
import { isFixTopic } from "../loops/shared/fix-topic.ts";
import { containment } from "./statuses.ts";
import { checkFrozen, current, onHubNow, projectStore } from "./storage/homes.ts";
import { switchPath } from "./storage/store-home.ts";
import { write } from "./storage/write.ts";
import { by } from "./run.ts";
import { waitsOnHold } from "./questions.ts";
import type { BacklogRun } from "./run.ts";
import type { Copy } from "./storage/homes.ts";
import type { Areas } from "./topic-rows.ts";

type Item = import("./items.ts").Item;

/** A hotfix's claim in an item's notes (prd.sh hotfix --item's note; urgent-hotfix.ts claimedBy). */
const HOTFIX_CLAIM = /Hotfix hotfix-[a-z0-9-]+ opened by /;

/** The PRD rows of COPY's archive (none without an archive or its table). */
export const archivedRows = (run: BacklogRun, copy: Copy) => {
  const a = copy.archived();
  return a ? checks.archivedRowsOf(run.form, a.preamble) : [];
};

/** What stateOf needs, from dev and the worktrees. FETCHPLANS: the store fetched before its plans are listed. */
export function registryFacts(
  run: BacklogRun,
  items: Item[],
  fetchPlans: boolean,
): import("./topics.ts").Facts {
  const { config, mainCheckout, TRUNK, PLANNING } = run;
  const PLANS = `${config.paths.plans}/`;
  const plans = new Set(
    (run.tryGit(mainCheckout, "ls-tree", "--name-only", TRUNK, PLANS) ?? "")
      .split("\n")
      .map((f) => (f.startsWith(PLANS) ? /^(.+)-plan\.md$/.exec(f.slice(PLANS.length))?.[1] : undefined))
      .flatMap((t) => (t ? [t] : [])),
  );
  const worktrees = prdWorktrees(run);
  const waiting = listing.countByTopic(items, "triaged");
  const blocked = listing.countByTopic(items, "blocked");
  // With the setting, a topic whose plan is only in the store is planned too.
  if (PLANNING) {
    if (!run.planned)
      throw new fmt.BacklogError(
        `${storeNameOf(config)}'s plans are in the private store, and which topics have one wasn't handed in: run ${run.form.tool.backlog}, not this file`,
      );
    for (const t of run.planned(config, { fetch: fetchPlans })) plans.add(t);
  }
  return { plans, worktrees, waiting, blocked };
}

/** The topics with a prd/ worktree. */
export const prdWorktrees = ({ worktreeList, PREFIX }: BacklogRun) =>
  new Set(
    [...worktreeList.matchAll(/^branch refs\/heads\/(.+)$/gm)]
      .map((m) => m[1] ?? "")
      .filter((b) => b.startsWith(PREFIX.prd ?? ""))
      .map((b) => b.slice((PREFIX.prd ?? "").length)),
  );

/**
 * Refuse filing waiting ITEMS into a topic that can't take them (checks.filingRefusal, RISA-1623):
 * checked only against a registry in the new form (a backlog with none has nothing to check).
 * COPY: the one being edited, for its archived topics.
 */
export function refuseFiling(run: BacklogRun, preamble: string, items: Item[], copy: Copy): void {
  if (reg.parseRegistry(run.form, preamble).format !== "new") return;
  const rows = reg.rowsOf(run.form, preamble);
  const archived = archivedRows(run, copy);
  for (const it of items) {
    if (!it.prd || !reg.WAITING.includes(it.status)) continue;
    // A topic the project redirects: add and ci-file follow it; a set names it (RISA-4346).
    const to = listing.redirectedTopic(run.config, it.prd);
    if (to !== it.prd)
      throw new fmt.BacklogError(
        `${it.id}: the project files ${it.prd}'s waiting items in ${to} (backlog.redirects); set prd=${to}`,
      );
    const why = checks.filingRefusal(run.form, rows, archived, it.prd);
    if (why) throw new fmt.BacklogError(why);
  }
}

/**
 * Why waiting work can't be filed into TOPIC (checks.filingRefusal), or null: a registry not in
 * the new form (none at all too) refuses nothing.
 */
export function topicRefusal(run: BacklogRun, preamble: string, topic: string, copy: Copy): string | null {
  if (reg.parseRegistry(run.form, preamble).format !== "new") return null;
  return checks.filingRefusal(run.form, reg.rowsOf(run.form, preamble), archivedRows(run, copy), topic);
}

/** The orders that items carry, read once a run. */
const ordersOf = (run: BacklogRun) =>
  run.once("order items", () => run.orderItems({ config: run.config, env: run.env }));

/** `project: "lead"` of each order ITEM carries, or "" for none. */
const ordersNamed = (run: BacklogRun, item: Item): string =>
  (ordersOf(run).items.get(item.id) ?? []).map((o) => `${o.project}: "${o.lead}"`).join("; ");

/**
 * Why one of ITEMS can't wait in its topic, or null: it carries an order of the user's, and the topic is
 * on hold, where it would lie unseen; or whether it carries one can't be told. The orders are read only
 * for an item in a held topic.
 */
export function heldOrderRefusal(run: BacklogRun, preamble: string, items: Item[]): string | null {
  if (!items.length || reg.parseRegistry(run.form, preamble).format !== "new") return null;
  const rows = reg.rowsOf(run.form, preamble);
  for (const it of items) {
    if (!waitsOnHold(it, rows)) continue;
    const orders = ordersNamed(run, it);
    if (orders)
      return `${it.id} carries an order of the user's (${orders}), and ${it.prd} is on hold, where nothing picks it up: put it in a topic that isn't (${run.form.tool.backlog} set ${it.id} prd=<topic>)`;
    const { unread } = ordersOf(run);
    if (unread.length)
      return `${it.prd} is on hold, and whether ${it.id} carries an order of the user's can't be told: not read: ${unread.join("; ")}. Try again once it can be, or put it in a topic that isn't on hold`;
  }
  return null;
}

/** heldOrderRefusal's answer where this command can never tell (OrderItems' `elsewhere`): no rule refused the item. */
export class OrdersElsewhere extends fmt.BacklogError {}

/** Throws heldOrderRefusal's answer. */
export function refuseHeldOrder(run: BacklogRun, preamble: string, items: Item[]): void {
  const why = heldOrderRefusal(run, preamble, items);
  if (why) throw new (ordersOf(run).elsewhere ? OrdersElsewhere : fmt.BacklogError)(why);
}

/**
 * The waiting ITEMS of TOPIC, just put on hold, that carry an order, a line each on stderr. The hold
 * stands whatever this finds: orders that can't be read are said too.
 */
export function tellHeldOrders(run: BacklogRun, topic: string, items: Item[]): void {
  try {
    if (items.length)
      for (const what of ordersOf(run).unread)
        run.warn(`more items in ${topic}, now on hold, may carry an order of the user's: not read: ${what}`);
    for (const it of items) {
      const orders = ordersNamed(run, it);
      if (orders)
        run.warn(`${it.id} waits in ${topic}, now on hold, and carries an order of the user's (${orders})`);
    }
  } catch (e) {
    run.warn(
      `whether an item in ${topic}, now on hold, carries an order of the user's can't be told: ${e instanceof Error ? e.message : e}`,
    );
  }
}

/** Whether TOPIC is a fix topic that isn't open, in a project with no open one to name instead. */
export function lacksFixTopic(run: BacklogRun, topic: string): boolean {
  const { preamble } = current(run).backlog();
  if (!isFixTopic(topic) || reg.parseRegistry(run.form, preamble).format !== "new") return false;
  return !checks.openFixTopics(reg.rowsOf(run.form, preamble)).length;
}

/**
 * The repo's areas, read once by what the caller handed in; null with no map. Where there is a map
 * and nothing was handed in to read it, a refusal: never a claim read as no paths.
 */
export function areasOf(run: BacklogRun): Areas | null {
  const { areas } = run;
  if (areas) return run.once("areas", () => areas(run.mainCheckout));
  if (existsSync(join(run.mainCheckout, MAP_PATH)))
    throw new fmt.BacklogError(
      `a topic claims an area of this repo (${MAP_PATH}), and what the areas are wasn't handed in: run ${run.form.tool.backlog}, not this file`,
    );
  return null;
}

/**
 * Refuses PAIRS' hot= claims naming a context the repo's map doesn't define (RISA-1908),
 * before anything is written.
 */
export function refuseUnknownAreas(run: BacklogRun, pairs: string[]): void {
  const hot = pairs.filter((p) => p.startsWith("hot=")).flatMap((p) => reg.parseList(p.slice(4)));
  if (!claimsArea(hot)) return;
  const areas = areasOf(run);
  const bad = listing.unknownAreas(hot, areas);
  if (!bad.length) return;
  const names = areas ? `its contexts: ${areas.names.join(", ")}` : "this repo has none";
  throw new fmt.BacklogError(
    `hot=${bad.join(",")}: ${bad.length === 1 ? "names a context" : "name contexts"} ${MAP_PATH} doesn't define (${names})`,
  );
}

/**
 * `prd list`'s rows, each with its worked-out state, and the backlog they came from. FETCH: the
 * store fetched first, else its last fetched copy. FETCHPLANS false: its plans from that copy too
 * (a close-out, which reads no row's planned state; RISA-4593). COPY: the backlog, where the caller has
 * read it. WANTED: the items to read; the rows' states and counts need the open ones.
 */
export function listRows(
  run: BacklogRun,
  {
    fetch = false,
    fetchPlans = true,
    copy: given,
    wanted,
  }: { fetch?: boolean; fetchPlans?: boolean; copy?: Copy; wanted?: "all" | "open" } = {},
) {
  const { config } = run;
  // No fetch of the store unless asked (RISA-1250): writers fetch, and the dispatcher's tick passes --fetch.
  // A moved backlog is read from the hub, never fetched; --fetch still fetches the store.
  if (fetch && onHubNow(run)) {
    projectStore(run).read(switchPath(config) as string);
    checkFrozen(run);
  }
  const copy = given ?? current(run, { fetch: fetch || "if-missing", wanted });
  const b = copy.backlog();
  // An After naming an archived (done) topic is met: the dispatcher reads this list.
  const live = checks.withoutAfter(
    reg.rowsOf(run.form, b.preamble),
    new Set(archivedRows(run, copy).map((r) => r.topic)),
  );
  // The plans are listed from the copy of the store this read just fetched (RISA-4562).
  const facts = registryFacts(run, b.items, fetchPlans && !fetch && !copy.storeRead);
  const project = { form: run.form, config, areas: () => areasOf(run) };
  return { b, copy, rows: listing.listed(project, live, b.items, facts) };
}

/**
 * The backlog B's items (COPY's, parsed) for the dispatcher's tick, read with its rows (RISA-3725): the open
 * items as `list --json` has them (id, status, prd), an in-progress one with its notes (a
 * hotfix's claim), a done one with them only when they hold a claim (its hotfix's worktree
 * keeps its lane until `risa rm`, RISA-1746), and the count `unblock` would look at (its
 * blocked items). DIGEST: the fleet digest's fields and closed ids too.
 */
export function listItems(
  run: BacklogRun,
  b: import("./items.ts").Backlog,
  copy: Copy,
  { digest = false }: { digest?: boolean } = {},
) {
  const status = containment(run, false);
  status.prime(b.items);
  const items = b.items
    .map((i) => ({
      ...(digest ? i : { id: i.id, prd: i.prd, notes: i.notes }),
      status: status(i),
    }))
    .filter((i) => !["live", "dropped"].includes(i.status))
    .map(({ notes, ...i }) =>
      notes && (i.status === "in-progress" || (i.status === "done" && HOTFIX_CLAIM.test(notes)))
        ? { ...i, notes }
        : i,
    );
  const blocked = b.items.filter((i) => i.status === "blocked" && i.waits).length;
  // --digest (RISA-3734): the fleet digest's items in the same read, and the ids it only
  // takes the highest of (RISA-1763): the archive's items stay out, over half the list.
  const open = new Set(items.map((i) => i.id));
  const closed = digest
    ? [...b.items, ...(copy.archived()?.items ?? [])].map((i) => i.id).filter((id) => !open.has(id))
    : undefined;
  return { items, blocked, closed };
}

/** `prd sweep`: TOPIC's in-progress items to landed in one commit, and their ids. None: no write. */
export function sweep(run: BacklogRun, topic: string): string[] {
  const open = current(run).backlog().items;
  if (!open.some((it) => it.prd === topic && it.status === "in-progress")) return [];
  return write(
    run,
    "prd sweep",
    (ids: string[]) => ({ ids, text: `${amend.idList(ids)}: prd sweep ${topic}: its topic is done` }),
    (b) => fmt.sweepDone(b, topic, by(run)),
  );
}
