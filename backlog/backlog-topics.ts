// The topic table of `risa backlog` (RISA-3933): the PRD registry's commands. Every function
// takes the run (backlog-context.ts) first.
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import * as reg from "./topics.ts";
import * as checks from "./topic-checks.ts";
import * as listing from "./topic-rows.ts";
import { claimsArea } from "../loops/shared/area-claim.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MAP_PATH, storeNameOf } from "../loops/config/config.ts";
import { archivedRows, containment } from "./backlog-shared.ts";
import { hotText } from "./arguments.ts";
import { checkFrozen, current, onHubNow, projectStore } from "./storage/homes.ts";
import { switchPath } from "./storage/store-home.ts";
import type { Opts } from "./arguments.ts";
import type { Copy } from "./storage/homes.ts";
import { write } from "./storage/write.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Areas } from "./topic-rows.ts";

type Item = import("./items.ts").Item;

/** A hotfix's claim in an item's notes (prd.sh hotfix --item's note; urgent-hotfix.ts claimedBy). */
const HOTFIX_CLAIM = /Hotfix hotfix-[a-z0-9-]+ opened by /;

// ---- the PRD registry ---------------------------------------------------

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
const prdWorktrees = ({ worktreeList, PREFIX }: BacklogRun) =>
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

/**
 * The repo's areas, read once by what the caller handed in; null with no map. Where there is a map
 * and nothing was handed in to read it, a refusal: never a claim read as no paths.
 */
export function areasOf(run: BacklogRun): Areas | null {
  if (run.areasRead !== undefined) return run.areasRead;
  if (!run.areas && existsSync(join(run.mainCheckout, MAP_PATH)))
    throw new fmt.BacklogError(
      `a topic claims an area of this repo (${MAP_PATH}), and what the areas are wasn't handed in: run ${run.form.tool.backlog}, not this file`,
    );
  return (run.areasRead = run.areas?.(run.mainCheckout) ?? null);
}

/**
 * Refuses PAIRS' hot= claims naming a context the repo's map doesn't define (RISA-1908),
 * before anything is written.
 */
function refuseUnknownAreas(run: BacklogRun, pairs: string[]): void {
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

/** One locked write of the registry: `edit` gets the rows and returns the new ones. */
function writeRegistry(
  run: BacklogRun,
  tool: string,
  text: string,
  edit: (rows: import("./topics.ts").Row[]) => import("./topics.ts").Row[],
): void {
  write(run, tool, { ids: [], text }, (b) => {
    b.preamble = reg.withRows(run.form, b.preamble, edit(reg.rowsOf(run.form, b.preamble)));
  });
}

/**
 * `prd list`'s rows, each with its worked-out state, and the backlog they came from. FETCH: the
 * store fetched first, else its last fetched copy. FETCHPLANS false: its plans from that copy too
 * (status, which reads no row's planned state; RISA-4593). COPY: the backlog, where the caller has
 * read it.
 */
export function listRows(
  run: BacklogRun,
  {
    fetch = false,
    fetchPlans = true,
    copy: given,
  }: { fetch?: boolean; fetchPlans?: boolean; copy?: Copy } = {},
) {
  const { config } = run;
  // No fetch of the store unless asked (RISA-1250): writers fetch, and the dispatcher's tick passes --fetch.
  // A moved backlog is read from the hub, never fetched; --fetch still fetches the store.
  if (fetch && onHubNow(run)) {
    projectStore(run).read(switchPath(config) as string);
    checkFrozen(run);
  }
  const copy = given ?? current(run, { fetch: fetch || "if-missing" });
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
    (b) => fmt.sweepDone(b, topic, { by: run.who(), date: run.today() }),
  );
}

export function prd(run: BacklogRun, pos: string[], opts: Opts): void {
  const { ARCHIVE_NAME } = run;
  const [sub, topic = "", ...pairs] = pos;
  switch (sub) {
    case "list":
    case undefined: {
      const { b, copy, rows: all } = listRows(run, { fetch: !!opts.fetch });
      // --pending: the rows still to run, for a reader that acts only on those (RISA-1969).
      // The text leaves the done rows out unless --all (RISA-1999: a fresh session's read
      // grew with every topic finished); --json keeps them, for its readers' state checks.
      const left = opts.pending ? ["done", "hold"] : opts.all || opts.json ? [] : ["done"];
      const out = all.filter((r) => !left.includes(r.state));
      // --items: the items with the rows, in one read (the dispatcher's tick makes the same one
      // in its own process, tick-read.ts).
      if (opts.json && opts.items)
        return console.log(
          JSON.stringify({ rows: out, ...listItems(run, b, copy, { digest: !!opts.digest }) }),
        );
      if (opts.json) return console.log(JSON.stringify(out));
      // A held row's reason goes on its own line under it: the columns stay narrow.
      const show = out.map((r) => ({
        prd: r.topic,
        state: r.state,
        flags: r.flags.join(",") || "—",
        after: r.after.join(",") || "—",
        waiting: String(r.waiting),
        hot: hotText(r.hot),
      }));
      const head = {
        prd: "PRD",
        state: "STATE",
        flags: "FLAGS",
        after: "AFTER",
        waiting: "WAITING",
        hot: "HOT FILES",
      };
      // --pending leaves out the hot files too: the widest column, read by the planners, not its reader.
      const keys = (Object.keys(head) as (keyof typeof head)[]).filter((k) => !opts.pending || k !== "hot");
      const w = Object.fromEntries(
        keys.map((k) => [k, Math.max(head[k].length, ...show.map((r) => r[k].length))]),
      );
      const line = (r: typeof head) =>
        keys.map((k, i) => (i === keys.length - 1 ? r[k] : r[k].padEnd(w[k]!))).join("  ");
      console.log(line(head));
      show.forEach((r, i) => {
        console.log(line(r));
        const row = out[i]!;
        if (row.held) console.log(`  on hold since ${reg.heldText(row)}`);
      });
      if (!show.length) console.log("(no PRDs)");
      if (all.length > out.length)
        console.log(
          opts.pending
            ? `${all.length - out.length} done or held: ${run.form.tool.backlog} prd list --all lists them`
            : `${all.length - out.length} done: ${run.form.tool.backlog} prd list --all lists them`,
        );
      return;
    }
    case "add": {
      const p = listing.position(opts, { last: true });
      refuseUnknownAreas(run, pairs);
      const reopened = write(
        run,
        "prd add",
        (back) => ({ ids: [], text: `prd add ${topic}${back ? " (reopened from the archive)" : ""}` }),
        (b, c) => {
          const rows = reg.rowsOf(run.form, b.preamble);
          const archived = archivedRows(run, c.copy);
          const back = reg.reopenRow(run.form, rows, archived, topic, pairs, p, { today: run.today() });
          const taken = archived.map((r) => r.topic);
          b.preamble = reg.withRows(
            run.form,
            b.preamble,
            back?.rows ??
              reg.addRow(run.form, rows, topic, pairs, p, { today: run.today(), archived: taken }),
          );
          if (back) {
            const a = c.archive();
            a.preamble = checks.withArchivedRows(run.form, a.preamble, back.archived);
          }
          return back !== null;
        },
      );
      return console.log(`${reopened ? "reopened" : "added"} ${topic}`);
    }
    case "show": {
      if (!topic) throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd show <topic> [--json]`);
      const copy = current(run);
      const b = copy.backlog();
      const live = reg.rowsOf(run.form, b.preamble).find((r) => r.topic === topic);
      const r = live ?? archivedRows(run, copy).find((a) => a.topic === topic);
      if (!r) throw new fmt.BacklogError(`no PRD row "${topic}" (${run.form.tool.backlog} prd list --all)`);
      const facts = registryFacts(run, b.items, !copy.storeRead);
      const out = {
        ...r,
        state: reg.stateOf(r, facts),
        waiting: facts.waiting.get(r.topic) ?? 0,
        archived: !live,
      };
      if (opts.json) return console.log(JSON.stringify(out));
      console.log(`${r.topic} · ${out.state}${live ? "" : ` (archived in ${ARCHIVE_NAME})`}`);
      console.log(`  flags: ${r.flags.join(", ") || "—"}`);
      if (r.held) console.log(`  on hold since ${reg.heldText(r)}`);
      console.log(`  after: ${r.after.join(", ") || "—"}`);
      console.log(`  waiting: ${out.waiting}`);
      console.log(`  hot files: ${r.hot.join(", ") || "—"}`);
      console.log(`  notes: ${r.notes || "—"}`);
      if (r.review) console.log(`  design review: go ${reg.reviewText(r)}`);
      return;
    }
    case "archive": {
      if (topic)
        throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd archive (it moves every done row)`);
      const res = write(
        run,
        "prd archive",
        (x: ReturnType<typeof checks.archiveDone>) => ({
          ids: [],
          text: `prd archive ${x.moved.length} done row${x.moved.length === 1 ? "" : "s"}: ${x.moved.map((r) => r.topic).join(", ")}`,
        }),
        (b, c) => {
          const x = checks.archiveDone(reg.rowsOf(run.form, b.preamble), prdWorktrees(run));
          if (!x.moved.length) return x;
          b.preamble = reg.withRows(run.form, b.preamble, x.rows);
          const a = c.archive();
          a.preamble = checks.withArchivedRows(run.form, a.preamble, [
            ...checks.archivedRowsOf(run.form, a.preamble),
            ...x.moved,
          ]);
          return x;
        },
      );
      console.log(
        res.moved.length
          ? `archived ${res.moved.length} done PRD row${res.moved.length === 1 ? "" : "s"} to ${ARCHIVE_NAME}: ${res.moved.map((r) => r.topic).join(", ")}`
          : "no done PRD rows to archive",
      );
      if (res.kept.length) console.log(`kept ${res.kept.join(", ")}: a prd/ worktree is still there`);
      return;
    }
    case "set":
      if (!topic) throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd set <topic> key=value…`);
      refuseUnknownAreas(run, pairs);
      // A lift with why= carries the lift's word in the commit, never on the row (RISA-1876).
      write(
        run,
        "prd set",
        (x: { lifted?: string | null } | undefined) => ({
          ids: [],
          text: `prd set ${topic}: ${x?.lifted ? `hold lifted: ${x.lifted}; ` : ""}${pairs.join(", ")}`,
        }),
        (b, c) => {
          const rows = reg.rowsOf(run.form, b.preamble);
          // The archive is read only for a missing row, to name the way back.
          const archived = rows.some((r) => r.topic === topic) ? [] : archivedRows(run, c.copy);
          const next = reg.updateRow(run.form, rows, topic, pairs, { today: run.today(), archived });
          // A follow-on released empty starts with nothing to build (RISA-2333).
          const left = b.items.filter((i) => i.prd === topic && !fmt.FINISHED.includes(i.status)).length;
          const row = (r: import("./topics.ts").Row[]) =>
            r.find((x) => x.topic === topic) as import("./topics.ts").Row;
          const why = checks.liftRefusal(run.form, row(rows), row(next), left);
          if (why) throw new fmt.BacklogError(why);
          b.preamble = reg.withRows(run.form, b.preamble, next);
          return { lifted: checks.liftWord(row(rows), row(next), pairs) };
        },
      );
      return console.log(`updated ${topic}`);
    case "move": {
      if (!topic)
        throw new fmt.BacklogError(
          `usage: ${run.form.tool.backlog} prd move <topic> --first|--last|--before T|--after T`,
        );
      const p = listing.position(opts, null);
      const where =
        "first" in p
          ? "first"
          : "last" in p
            ? "last"
            : "before" in p
              ? `before ${p.before}`
              : `after ${p.after}`;
      writeRegistry(run, "prd move", `prd move ${topic} ${where}`, (rows) =>
        reg.moveRow(run.form, rows, topic, p),
      );
      return console.log(`moved ${topic} ${where}`);
    }
    case "sweep": {
      // The close-out (RISA-1293): a done topic's in-progress items land.
      if (!topic || pairs.length)
        throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd sweep <topic>`);
      const swept = sweep(run, topic);
      return console.log(`swept: ${swept.length ? swept.join(", ") : "none"}`);
    }
    default:
      throw new fmt.BacklogError(`unknown prd command "${sub}" (list, show, add, set, move, archive, sweep)`);
  }
}
