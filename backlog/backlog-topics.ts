// The topic table of `risa backlog` (RISA-3933): the PRD registry's commands, and the plans,
// preferences and memory copies. Every function takes the run (backlog-context.ts) first; a
// command's own module (plan-copy and the rest, loaded by backlog.mjs only when it runs) and
// backlog.mjs's usage lines come as arguments.
import * as amend from "./amend.ts";
import * as fmt from "./format.ts";
import * as reg from "./registry.ts";
import * as checks from "./registry-checks.ts";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { liveHot, neverHot, toolCmd } from "../loops/config/config.ts";
import { MAP_PATH, hasContextClaim, hotPrefixes, loadMapOrNull, unknownAreas } from "../loops/context-map.ts";
import { UsageError } from "./backlog-context.ts";
import { archivedRows, containment } from "./backlog-shared.ts";
import { checkFrozen, hotText, onHubNow, projectStore, read, readArchive } from "./backlog-store-io.ts";
import { write } from "./backlog-store-commit.ts";
import type { BacklogRun } from "./backlog-context.ts";

type Item = import("./format.ts").Item;
/** A command's `--` options, as parseArgs gives them. */
type Opts = Record<string, string | true | undefined>;

/** A hotfix's claim in an item's notes (prd.sh hotfix --item's note; urgent-hotfix.ts claimedBy). */
const HOTFIX_CLAIM = /Hotfix hotfix-[a-z0-9-]+ opened by /;

// ---- the PRD registry ---------------------------------------------------

/** What stateOf needs, from dev and the worktrees. FETCHPLANS: the store fetched before its plans are listed. */
export function registryFacts(
  run: BacklogRun,
  items: Item[],
  fetchPlans = !run.storeFetched,
): import("./registry.ts").Facts {
  const { config, mainCheckout, TRUNK, worktreeList, PREFIX, PLANNING } = run;
  const PLANS = `${config.paths.plans}/`;
  const plans = new Set(
    (run.tryGit(mainCheckout, "ls-tree", "--name-only", TRUNK, PLANS) ?? "")
      .split("\n")
      .map((f) => (f.startsWith(PLANS) ? /^(.+)-plan\.md$/.exec(f.slice(PLANS.length))?.[1] : undefined))
      .flatMap((t) => (t ? [t] : [])),
  );
  const worktrees = new Set(
    [...worktreeList.matchAll(/^branch refs\/heads\/(.+)$/gm)]
      .map((m) => m[1] ?? "")
      .filter((b) => b.startsWith(PREFIX.prd ?? ""))
      .map((b) => b.slice((PREFIX.prd ?? "").length)),
  );
  const waiting = new Map<string, number>();
  const blocked = new Map<string, number>();
  for (const i of items) {
    if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    if (i.prd && i.status === "blocked") blocked.set(i.prd, (blocked.get(i.prd) ?? 0) + 1);
  }
  // With the setting, a topic whose plan is only in the store is planned too.
  if (PLANNING) for (const t of run.planHome!.storeTopics(config, { fetch: fetchPlans })) plans.add(t);
  return { plans, worktrees, waiting, blocked };
}

/** Unfinished items (triaged or in-progress) per topic: the pick's spent-row rule reads them (RISA-1166). */
const openItems = (items: Item[]) => {
  const open = new Map<string, number>();
  for (const i of items)
    if (i.prd && (i.status === "triaged" || i.status === "in-progress"))
      open.set(i.prd, (open.get(i.prd) ?? 0) + 1);
  return open;
};

/** "--first", "--last", "--before T", "--after T" → a position (or `fallback`). */
function position(opts: Opts, fallback: import("./registry.ts").Position | null) {
  const given = [
    opts.first && { first: true as const },
    opts.last && { last: true as const },
    opts.before !== undefined && { before: opts.before as string },
    opts.after !== undefined && { after: opts.after as string },
  ].flatMap((p) => (p ? [p] : []));
  if (given.length > 1) throw new fmt.BacklogError("give one of --first, --last, --before, --after");
  if (!given.length && !fallback)
    throw new fmt.BacklogError("where to? --first, --last, --before T or --after T");
  return given[0] ?? (fallback as import("./registry.ts").Position);
}

/**
 * Refuse filing waiting ITEMS into a topic that can't take them (checks.filingRefusal, RISA-1623):
 * checked only against a registry in the new form (a backlog with none has nothing to check).
 */
export function refuseFiling(run: BacklogRun, preamble: string, items: Item[]): void {
  if (reg.parseRegistry(preamble).format !== "new") return;
  const rows = reg.rowsOf(preamble);
  const archived = archivedRows(run);
  for (const it of items) {
    if (!it.prd || !reg.WAITING.includes(it.status)) continue;
    // A topic the project redirects: add and ci-file follow it; a set names it (RISA-4346).
    const to = redirectedTopic(run.config, it.prd);
    if (to !== it.prd)
      throw new fmt.BacklogError(
        `${it.id}: the project files ${it.prd}'s waiting items in ${to} (backlog.redirects); set prd=${to}`,
      );
    const why = checks.filingRefusal(rows, archived, it.prd);
    if (why) throw new fmt.BacklogError(why);
  }
}

/**
 * The topic a waiting item filed into PRD lands in: the project's `backlog.redirects` followed
 * (RISA-4346), PRD itself when none names it. A loop of redirects stops where it would repeat.
 */
export function redirectedTopic(config: BacklogRun["config"], prd: string): string {
  const redirects = (config.backlog?.redirects ?? {}) as Record<string, string | undefined>;
  const seen = new Set([prd]);
  let topic = prd;
  for (let next = redirects[topic]; next && !seen.has(next); next = redirects[topic]) {
    seen.add(next);
    topic = next;
  }
  return topic;
}

/** A waiting ITEM filed into a redirected topic moved to its target; the target, or null when it stays. */
export function followRedirect(run: BacklogRun, item: Item): string | null {
  if (!item.prd || !reg.WAITING.includes(item.status)) return null;
  const to = redirectedTopic(run.config, item.prd);
  if (to === item.prd) return null;
  item.prd = to;
  return to;
}

/**
 * Why waiting work can't be filed into TOPIC (checks.filingRefusal), or null: a registry not in
 * the new form (none at all too) refuses nothing.
 */
export function topicRefusal(run: BacklogRun, preamble: string, topic: string): string | null {
  if (reg.parseRegistry(preamble).format !== "new") return null;
  return checks.filingRefusal(reg.rowsOf(preamble), archivedRows(run), topic);
}

export const repoMap = (run: BacklogRun) =>
  (run.contextMap === undefined
    ? (run.contextMap = loadMapOrNull(run.mainCheckout))
    : run.contextMap) as ReturnType<typeof loadMapOrNull>;

/**
 * Refuses PAIRS' hot= claims naming a context the repo's map doesn't define (RISA-1908),
 * before anything is written.
 */
function refuseUnknownAreas(run: BacklogRun, pairs: string[]): void {
  const hot = pairs.filter((p) => p.startsWith("hot=")).flatMap((p) => reg.parseList(p.slice(4)));
  if (!hasContextClaim(hot)) return;
  const map = repoMap(run);
  const bad = unknownAreas(hot, map);
  if (!bad.length) return;
  const names = map ? `its contexts: ${map.contexts.map((c) => c.name).join(", ")}` : "this repo has none";
  throw new fmt.BacklogError(
    `hot=${bad.join(",")}: ${bad.length === 1 ? "names a context" : "name contexts"} ${MAP_PATH} doesn't define (${names})`,
  );
}

/** One locked write of the registry: `edit` gets the rows and returns the new ones. */
function writeRegistry(
  run: BacklogRun,
  tool: string,
  text: string,
  edit: (rows: import("./registry.ts").Row[]) => import("./registry.ts").Row[],
): void {
  write(run, tool, { ids: [], text }, (b) => {
    b.preamble = reg.withRows(b.preamble, edit(reg.rowsOf(b.preamble)));
  });
}

/**
 * `prd list`'s rows, each with its worked-out state, and the backlog they came from. FETCH: the
 * store fetched first, else its last fetched copy. FETCHPLANS false: its plans from that copy too
 * (status, which reads no row's planned state; RISA-4593).
 */
export function listRows(
  run: BacklogRun,
  { fetch = false, fetchPlans = true }: { fetch?: boolean; fetchPlans?: boolean } = {},
) {
  const { config } = run;
  // No fetch of the store unless asked (RISA-1250): writers fetch, and the dispatcher's tick passes --fetch.
  if (!fetch) run.storeCached = true;
  // A moved backlog is read from the hub, never fetched; --fetch still fetches the store.
  else if (onHubNow(run)) {
    projectStore(run).read(run.home?.switchPath(config) as string);
    run.storeFetched = true; // registryFacts lists the store's plans from this copy (RISA-4562)
    checkFrozen(run);
  }
  const b = read(run);
  // An After naming an archived (done) topic is met: the dispatcher reads this list.
  const rows = checks.withoutAfter(reg.rowsOf(b.preamble), new Set(archivedRows(run).map((r) => r.topic)));
  const facts = registryFacts(run, b.items, fetchPlans && !run.storeFetched);
  const open = openItems(b.items);
  // The waiting items' ids: the dispatcher's memory of a parked standing topic reads them (RISA-1569).
  const all = rows.map((r) => ({
    ...r,
    // A row written before RISA-2806 may still hold a path no topic holds: left out (the
    // project's own `hot.never` too, RISA-3325).
    hot: liveHot(r.hot, neverHot(config)),
    // The claims as paths (RISA-1908): a context:<name> as its folder and listed modules.
    hotPaths: liveHot(hotPrefixes(r.hot, hasContextClaim(r.hot) ? repoMap(run) : null), neverHot(config)),
    state: reg.stateOf(r, facts),
    waiting: facts.waiting.get(r.topic) ?? 0,
    waitingIds: b.items.filter((i) => i.prd === r.topic && i.status === "triaged").map((i) => i.id),
    // The waiting features: no fix a slice cuts, so the wave minimum leaves them out (RISA-2285).
    featureIds: b.items
      .filter((i) => i.prd === r.topic && i.status === "triaged" && i.type === "feature")
      .map((i) => i.id),
    open: open.get(r.topic) ?? 0,
    blocked: facts.blocked?.get(r.topic) ?? 0,
    // Where the project files this topic's waiting items (backlog.redirects): the dispatcher
    // doesn't count the ones still here (RISA-4233).
    ...(redirectedTopic(config, r.topic) === r.topic ? {} : { redirect: redirectedTopic(config, r.topic) }),
  }));
  return { b, rows: all };
}

/**
 * The backlog B's items for the dispatcher's tick, read with its rows (RISA-3725): the open
 * items as `list --json` has them (id, status, prd), an in-progress one with its notes (a
 * hotfix's claim), a done one with them only when they hold a claim (its hotfix's worktree
 * keeps its lane until `risa rm`, RISA-1746), and the count `unblock` would look at (its
 * blocked items). DIGEST: the fleet digest's fields and closed ids too.
 */
export function listItems(
  run: BacklogRun,
  b: import("./format.ts").Backlog,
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
    ? [...b.items, ...(readArchive(run, { lenient: true })?.items ?? [])]
        .map((i) => i.id)
        .filter((id) => !open.has(id))
    : undefined;
  return { items, blocked, closed };
}

/** `prd sweep`: TOPIC's in-progress items to landed in one commit, and their ids. None: no write. */
export function sweep(run: BacklogRun, topic: string): string[] {
  if (!read(run).items.some((it) => it.prd === topic && it.status === "in-progress")) return [];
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
      const { b, rows: all } = listRows(run, { fetch: !!opts.fetch });
      // --pending: the rows still to run, for a reader that acts only on those (RISA-1969).
      // The text leaves the done rows out unless --all (RISA-1999: a fresh session's read
      // grew with every topic finished); --json keeps them, for its readers' state checks.
      const left = opts.pending ? ["done", "hold"] : opts.all || opts.json ? [] : ["done"];
      const out = all.filter((r) => !left.includes(r.state));
      // --items: the items with the rows, in one read (the dispatcher's tick makes the same one
      // in its own process, tick-read.ts).
      if (opts.json && opts.items)
        return console.log(JSON.stringify({ rows: out, ...listItems(run, b, { digest: !!opts.digest }) }));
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
            ? `${all.length - out.length} done or held: ${toolCmd.backlog} prd list --all lists them`
            : `${all.length - out.length} done: ${toolCmd.backlog} prd list --all lists them`,
        );
      return;
    }
    case "add": {
      const p = position(opts, { last: true });
      refuseUnknownAreas(run, pairs);
      const reopened = write(
        run,
        "prd add",
        (back) => ({ ids: [], text: `prd add ${topic}${back ? " (reopened from the archive)" : ""}` }),
        (b, c) => {
          const rows = reg.rowsOf(b.preamble);
          const archived = archivedRows(run);
          const back = reg.reopenRow(rows, archived, topic, pairs, p, { today: run.today() });
          const taken = archived.map((r) => r.topic);
          b.preamble = reg.withRows(
            b.preamble,
            back?.rows ?? reg.addRow(rows, topic, pairs, p, { today: run.today(), archived: taken }),
          );
          if (back) {
            const a = c.archive();
            a.preamble = checks.withArchivedRows(a.preamble, back.archived);
          }
          return back !== null;
        },
      );
      return console.log(`${reopened ? "reopened" : "added"} ${topic}`);
    }
    case "show": {
      if (!topic) throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd show <topic> [--json]`);
      const b = read(run);
      const live = reg.rowsOf(b.preamble).find((r) => r.topic === topic);
      const r = live ?? archivedRows(run).find((a) => a.topic === topic);
      if (!r) throw new fmt.BacklogError(`no PRD row "${topic}" (${toolCmd.backlog} prd list --all)`);
      const facts = registryFacts(run, b.items);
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
        throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd archive (it moves every done row)`);
      const res = write(
        run,
        "prd archive",
        (x: ReturnType<typeof checks.archiveDone>) => ({
          ids: [],
          text: `prd archive ${x.moved.length} done row${x.moved.length === 1 ? "" : "s"}: ${x.moved.map((r) => r.topic).join(", ")}`,
        }),
        (b, c) => {
          const x = checks.archiveDone(reg.rowsOf(b.preamble), registryFacts(run, b.items).worktrees);
          if (!x.moved.length) return x;
          b.preamble = reg.withRows(b.preamble, x.rows);
          const a = c.archive();
          a.preamble = checks.withArchivedRows(a.preamble, [
            ...checks.archivedRowsOf(a.preamble),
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
      if (!topic) throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd set <topic> key=value…`);
      refuseUnknownAreas(run, pairs);
      // A lift with why= carries the lift's word in the commit, never on the row (RISA-1876).
      write(
        run,
        "prd set",
        (x: { lifted?: string | null } | undefined) => ({
          ids: [],
          text: `prd set ${topic}: ${x?.lifted ? `hold lifted: ${x.lifted}; ` : ""}${pairs.join(", ")}`,
        }),
        (b) => {
          const rows = reg.rowsOf(b.preamble);
          // The archive is read only for a missing row, to name the way back.
          const archived = rows.some((r) => r.topic === topic) ? [] : archivedRows(run);
          const next = reg.updateRow(rows, topic, pairs, { today: run.today(), archived });
          // A follow-on released empty starts with nothing to build (RISA-2333).
          const left = b.items.filter((i) => i.prd === topic && !fmt.FINISHED.includes(i.status)).length;
          const row = (r: import("./registry.ts").Row[]) =>
            r.find((x) => x.topic === topic) as import("./registry.ts").Row;
          const why = checks.liftRefusal(row(rows), row(next), left);
          if (why) throw new fmt.BacklogError(why);
          b.preamble = reg.withRows(b.preamble, next);
          return { lifted: checks.liftWord(row(rows), row(next), pairs) };
        },
      );
      return console.log(`updated ${topic}`);
    case "move": {
      if (!topic)
        throw new fmt.BacklogError(
          `usage: ${toolCmd.backlog} prd move <topic> --first|--last|--before T|--after T`,
        );
      const p = position(opts, null);
      const where =
        "first" in p
          ? "first"
          : "last" in p
            ? "last"
            : "before" in p
              ? `before ${p.before}`
              : `after ${p.after}`;
      writeRegistry(run, "prd move", `prd move ${topic} ${where}`, (rows) => reg.moveRow(rows, topic, p));
      return console.log(`moved ${topic} ${where}`);
    }
    case "sweep": {
      // The close-out (RISA-1293): a done topic's in-progress items land.
      if (!topic || pairs.length) throw new fmt.BacklogError(`usage: ${toolCmd.backlog} prd sweep <topic>`);
      const swept = sweep(run, topic);
      return console.log(`swept: ${swept.length ? swept.join(", ") : "none"}`);
    }
    default:
      throw new fmt.BacklogError(`unknown prd command "${sub}" (list, show, add, set, move, archive, sweep)`);
  }
}

/** A plan's kinds, as `plans show` takes them (plan-copy.ts's PLAN_KINDS). */
const SHOW_KINDS = ["prd", "plan", "history"];

/**
 * `plans show`'s kind, checked before plan-copy runs: one that isn't a plan kind
 * is a usage error, and a plan kind where the topic goes, with a topic-shaped
 * kind, says the two look swapped.
 */
function showKindCheck(topic: string, kind: string | undefined): void {
  if (SHOW_KINDS.includes(kind ?? "")) return;
  const shape = `show <topic> <${SHOW_KINDS.join("|")}>`;
  if (SHOW_KINDS.includes(topic) && /^[a-z0-9][a-z0-9-]*$/.test(kind ?? ""))
    throw new UsageError(
      `plans ${shape}: "${topic} ${kind}" looks swapped (try plans show ${kind} ${topic})`,
    );
  throw new UsageError(`plans ${shape}: "${kind ?? ""}" isn't one of ${SHOW_KINDS.join(", ")}`);
}

/** `plans pull|save|status|show`: the pulled copy (plan-copy.ts). */
export function plans(
  run: BacklogRun,
  c: typeof import("./plan-copy.ts"),
  pos: string[],
  opts: Opts,
  usageLines: (cmd: string) => string[],
): void {
  const { config, here, mainCheckout } = run;
  // `-m M` (a short flag parseArgs leaves in the positions), as `--message M`.
  const m = pos.indexOf("-m");
  const message = (m >= 0 ? pos.splice(m, 2)[1] : opts.message) as string | undefined;
  const [sub = "", topic = "", kind] = pos;
  if (!["pull", "save", "status", "show"].includes(sub)) {
    console.error(
      pos[0] === undefined ? "backlog: plans needs a command:" : `backlog: unknown plans command "${sub}":`,
    );
    for (const line of usageLines("plans")) console.error(line);
    process.exitCode = 2;
    return;
  }
  if (sub === "show") showKindCheck(topic, kind);
  reg.checkTopic(topic);
  const dir = resolve((opts.dir as string | undefined) ?? run.git(here, "rev-parse", "--show-toplevel"));
  // A `--dir` that isn't a git work tree: one line, not git's stack (RISA-2140).
  if (sub !== "show") {
    if (!existsSync(dir)) throw new fmt.BacklogError(`--dir ${dir} doesn't exist`);
    if (run.tryGit(dir, "rev-parse", "--is-inside-work-tree") !== "true")
      throw new fmt.BacklogError(
        `--dir ${dir} is not a git work tree (git init it first, or read the plan from the topic's worktree)`,
      );
  }
  const r =
    sub === "pull"
      ? c.pull(config, topic, dir, { fresh: Boolean(opts.new), keep: Boolean(opts.keep) })
      : sub === "save"
        ? c.save(config, topic, dir, message, { drop: Boolean(opts.drop) })
        : sub === "status"
          ? c.status(config, topic, dir)
          : sub === "show"
            ? c.show(config, mainCheckout, topic, kind as string, { ref: opts.ref as string | undefined })
            : null;
  if (!r) throw new fmt.BacklogError(`unknown plans command "${sub ?? ""}" (pull, save, status, show)`);
  // A show that finds no text exits 1 and says so, never silently 0.
  if (sub === "show" && "text" in r && !r.text && !r.code)
    Object.assign(r, { code: 1, lines: [...r.lines, `no ${kind} text for ${topic}`] });
  if ("text" in r && r.text !== null) process.stdout.write(r.text);
  for (const line of r.lines) ("text" in r ? console.error : console.log)(line);
  if (r.code) process.exitCode = r.code;
}

/** `prefs pull|save|show`: the pulled copy of the preferences (prefs-copy.ts). */
export function prefs(run: BacklogRun, c: typeof import("./prefs-copy.ts"), pos: string[], opts: Opts): void {
  const { config, here } = run;
  // `-m M` (a short flag parseArgs leaves in the positions), as `--message M`.
  const m = pos.indexOf("-m");
  const message = (m >= 0 ? pos.splice(m, 2)[1] : opts.message) as string | undefined;
  const [sub] = pos;
  const dir = resolve((opts.dir as string | undefined) ?? run.git(here, "rev-parse", "--show-toplevel"));
  const r =
    sub === "pull"
      ? c.pull(config, dir)
      : sub === "save"
        ? c.save(config, dir, message)
        : sub === "show"
          ? c.show(config, dir)
          : null;
  if (!r) throw new fmt.BacklogError(`unknown prefs command "${sub ?? ""}" (pull, save, show)`);
  if ("text" in r && r.text !== null) process.stdout.write(r.text);
  for (const line of r.lines) ("text" in r ? console.error : console.log)(line);
  if (r.code) process.exitCode = r.code;
}

/** `memory sync|status|retire|notice`: the project's Claude memory through its store (memory-copy.ts, memory-retire.ts). */
export function memory(
  run: BacklogRun,
  c: typeof import("./memory-copy.ts"),
  m: typeof import("./memory-retire.ts"),
  pos: string[],
  opts: Opts,
): void {
  const { config, mainCheckout } = run;
  const [sub] = pos;
  const how = opts["config-dir"] ? { configDir: resolve(opts["config-dir"] as string) } : {};
  const when = opts.when;
  if (when !== undefined && when !== "start" && when !== "end")
    throw new fmt.BacklogError(`--when takes start or end, not "${when}"`);
  if (sub === "notice") {
    const line = m.memoryNotice(config);
    if (line) console.log(line);
    return;
  }
  if (sub === "retire") {
    const done = opts.undo ? m.undo(config) : m.retire(config, mainCheckout, how);
    for (const line of done.lines) (done.status === "refused" ? console.error : console.log)(line);
    if (done.status === "refused") process.exitCode = 2;
    return;
  }
  const r =
    sub === "sync"
      ? c.sync(config, mainCheckout, { ...how, ...(when ? { when: when as "start" | "end" } : {}) })
      : sub === "status"
        ? c.status(config, mainCheckout, how)
        : null;
  if (!r) throw new fmt.BacklogError(`unknown memory command "${sub ?? ""}" (sync, status, retire, notice)`);
  // A skipped sync (busy) is the one line --quiet still prints.
  if (opts.quiet && r.status !== "busy") return;
  for (const line of r.lines) console.log(line);
}
