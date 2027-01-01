// `risa backlog prd`: the topics' own words, each printing what it did or found.
import { parkedRow } from "../loops/shared/parked-row.ts";
import * as fmt from "./items.ts";
import * as reg from "./topics.ts";
import * as checks from "./topic-checks.ts";
import * as listing from "./topic-rows.ts";
import { needLines } from "./topic-needs.ts";
import { hotText } from "./arguments.ts";
import { current } from "./storage/homes.ts";
import { write } from "./storage/write.ts";
import {
  archivedRows,
  listItems,
  listRows,
  prdWorktrees,
  refuseUnknownAreas,
  registryFacts,
  sweep,
  tellHeldOrders,
} from "./topic-facts.ts";
import type { Opts } from "./arguments.ts";
import type { BacklogRun } from "./run.ts";

type Row = import("./topics.ts").Row;

/** A word's topic, the words after it and its options. */
interface Words {
  topic: string;
  pairs: string[];
  opts: Opts;
}

/** `list` */
function list(run: BacklogRun, { opts }: Words): void {
  const { b, copy, rows: all } = listRows(run, { fetch: !!opts.fetch });
  // --pending: the rows still to run, for a reader that acts only on those (RISA-1969).
  // The text leaves the done rows out unless --all (RISA-1999: a fresh session's read
  // grew with every topic finished); --json keeps them, for its readers' state checks.
  const left = opts.pending ? ["done", "hold"] : opts.all || opts.json ? [] : ["done"];
  const out = all.filter((r) => !left.includes(r.state));
  // --items: the items with the rows, in one read (the dispatcher's tick makes the same one
  // in its own process, tick-read.ts).
  if (opts.json && opts.items)
    return console.log(JSON.stringify({ rows: out, ...listItems(run, b, copy, { digest: !!opts.digest }) }));
  if (opts.json) return console.log(JSON.stringify(out));
  // A held row's reason goes on its own line under it: the columns stay narrow.
  const show = out.map((r) => ({
    prd: r.topic,
    state: r.state,
    flags: r.flags.join(",") || "—",
    after: r.after.join(",") || "—",
    waiting: `${r.waiting}${r.blocked ? ` (${r.blocked} blocked)` : ""}`,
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
    for (const need of needLines(run, row, row.state)) console.log(`  ${need}`);
  });
  if (!show.length) console.log("(no PRDs)");
  if (all.length > out.length)
    console.log(
      opts.pending
        ? `${all.length - out.length} done or held: ${run.form.tool.backlog} prd list --all lists them`
        : `${all.length - out.length} done: ${run.form.tool.backlog} prd list --all lists them`,
    );
}

/** The waiting items of B in TOPIC, when its row, BEFORE a write and AFTER it, was put on hold by it. */
const heldNow = (b: fmt.Backlog, topic: string, before: Row[], after: Row[]): fmt.Item[] => {
  const held = (rows: Row[]) => !!rows.find((r) => r.topic === topic)?.flags.includes("hold");
  return held(after) && !held(before)
    ? b.items.filter((i) => i.prd === topic && reg.WAITING.includes(i.status))
    : [];
};

/** `add <topic> [position] [flags=… after=… hot=… notes=…]` */
function add(run: BacklogRun, { topic, pairs, opts }: Words): void {
  const p = listing.position(opts, { last: true });
  refuseUnknownAreas(run, pairs);
  const { back: reopened, held } = write(
    run,
    "prd add",
    ({ back }: { back: boolean; held: fmt.Item[] }) => ({
      ids: [],
      text: `prd add ${topic}${back ? " (reopened from the archive)" : ""}`,
    }),
    (b, c) => {
      const rows = reg.rowsOf(run.form, b.preamble);
      const archived = archivedRows(run, c.copy);
      const back = reg.reopenRow(run.form, rows, archived, topic, pairs, p, { today: run.today() });
      const taken = archived.map((r) => r.topic);
      const next =
        back?.rows ?? reg.addRow(run.form, rows, topic, pairs, p, { today: run.today(), archived: taken });
      b.preamble = reg.withRows(run.form, b.preamble, next);
      if (back) {
        const a = c.archive();
        a.preamble = checks.withArchivedRows(run.form, a.preamble, back.archived);
      }
      return { back: back !== null, held: heldNow(b, topic, rows, next) };
    },
  );
  console.log(`${reopened ? "reopened" : "added"} ${topic}`);
  tellHeldOrders(run, topic, held);
}

/** `show <topic>` */
function show(run: BacklogRun, { topic, opts }: Words): void {
  if (!topic) throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd show <topic> [--json]`);
  const copy = current(run);
  const b = copy.backlog();
  const live = reg.rowsOf(run.form, b.preamble).find((r) => r.topic === topic);
  const r = live ?? archivedRows(run, copy).find((a) => a.topic === topic);
  if (!r) throw new fmt.BacklogError(`no PRD row "${topic}" (${run.form.tool.backlog} prd list --all)`);
  const facts = registryFacts(run, b.items, !copy.storeRead);
  const mine = b.items.filter((i) => i.prd === r.topic);
  const blocked = mine.filter((i) => i.status === "blocked");
  const out = {
    ...r,
    state: reg.stateOf(r, facts),
    waiting: facts.waiting.get(r.topic) ?? 0,
    blocked: blocked.length,
    archived: !live,
  };
  if (opts.json) return console.log(JSON.stringify(out));
  console.log(`${r.topic} · ${out.state}${live ? "" : ` (archived in ${run.ARCHIVE_NAME})`}`);
  console.log(`  flags: ${r.flags.join(", ") || "—"}`);
  if (r.held) console.log(`  on hold since ${reg.heldText(r)}`);
  for (const need of needLines(run, r, out.state)) console.log(`  ${need}`);
  console.log(`  after: ${r.after.join(", ") || "—"}`);
  console.log(`  waiting: ${out.waiting}`);
  if (blocked.length) {
    // Said of a topic to plan or start alone: what keeps any other from starting isn't its items (RISA-1268, RISA-6279).
    const count = (...of: string[]) => mine.filter((i) => of.includes(i.status)).length;
    const counts = {
      open: count("triaged", "in-progress"),
      waiting: count("triaged"),
      blocked: blocked.length,
    };
    const only = live && ["planned", "to-write"].includes(out.state) && parkedRow(counts);
    const which = blocked.map((i) => `${i.id} on ${i.waits}`).join(", ");
    console.log(
      `  blocked: ${which}${only ? " (nothing else is open: not started until one unblocks)" : ""}`,
    );
  }
  console.log(`  hot files: ${r.hot.join(", ") || "—"}`);
  console.log(`  notes: ${r.notes || "—"}`);
  if (r.review) console.log(`  design review: go ${reg.reviewText(r)}`);
}

/** `archive`: the done rows. */
function archive(run: BacklogRun, { topic }: Words): void {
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
      ? `archived ${res.moved.length} done PRD row${res.moved.length === 1 ? "" : "s"} to ${run.ARCHIVE_NAME}: ${res.moved.map((r) => r.topic).join(", ")}`
      : "no done PRD rows to archive",
  );
  if (res.kept.length) console.log(`kept ${res.kept.join(", ")}: a prd/ worktree is still there`);
}

/** `set <topic> key=value…` */
function set(run: BacklogRun, { topic, pairs }: Words): void {
  if (!topic) throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd set <topic> key=value…`);
  refuseUnknownAreas(run, pairs);
  // A lift with why= carries the lift's word in the commit, never on the row (RISA-1876).
  const { held } = write(
    run,
    "prd set",
    (x: { lifted?: string | null; held: fmt.Item[] }) => ({
      ids: [],
      text: `prd set ${topic}: ${x.lifted ? `hold lifted: ${x.lifted}; ` : ""}${pairs.join(", ")}`,
    }),
    (b, c) => {
      const rows = reg.rowsOf(run.form, b.preamble);
      // The archive is read only for a missing row, to name the way back.
      const archived = rows.some((r) => r.topic === topic) ? [] : archivedRows(run, c.copy);
      const next = reg.updateRow(run.form, rows, topic, pairs, { today: run.today(), archived });
      // A follow-on released empty starts with nothing to build (RISA-2333).
      const left = b.items.filter((i) => i.prd === topic && !fmt.FINISHED.includes(i.status)).length;
      const row = (r: Row[]) => r.find((x) => x.topic === topic) as Row;
      const why = checks.liftRefusal(run.form, row(rows), row(next), left);
      if (why) throw new fmt.BacklogError(why);
      b.preamble = reg.withRows(run.form, b.preamble, next);
      return {
        lifted: checks.liftWord(row(rows), row(next), pairs),
        held: heldNow(b, topic, rows, next),
      };
    },
  );
  console.log(`updated ${topic}`);
  tellHeldOrders(run, topic, held);
}

/** `move <topic> <position>` */
function move(run: BacklogRun, { topic, opts }: Words): void {
  if (!topic)
    throw new fmt.BacklogError(
      `usage: ${run.form.tool.backlog} prd move <topic> --first|--last|--before T|--after T`,
    );
  const p = listing.position(opts, null);
  const where =
    "first" in p ? "first" : "last" in p ? "last" : "before" in p ? `before ${p.before}` : `after ${p.after}`;
  write(run, "prd move", { ids: [], text: `prd move ${topic} ${where}` }, (b) => {
    const rows = reg.moveRow(run.form, reg.rowsOf(run.form, b.preamble), topic, p);
    b.preamble = reg.withRows(run.form, b.preamble, rows);
  });
  console.log(`moved ${topic} ${where}`);
}

/** `sweep <topic>`, the close-out (RISA-1293): a done topic's in-progress items land. */
function sweepOne(run: BacklogRun, { topic, pairs }: Words): void {
  if (!topic || pairs.length) throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} prd sweep <topic>`);
  const swept = sweep(run, topic);
  console.log(`swept: ${swept.length ? swept.join(", ") : "none"}`);
}

const WORDS: Record<string, (run: BacklogRun, w: Words) => void> = {
  list,
  show,
  add,
  set,
  move,
  archive,
  sweep: sweepOne,
};

/** `prd [word] …`: with no word, the list. */
export function prd(run: BacklogRun, pos: string[], opts: Opts): void {
  const [sub = "list", topic = "", ...pairs] = pos;
  const word = Object.hasOwn(WORDS, sub) ? WORDS[sub] : undefined;
  if (!word) throw new fmt.BacklogError(`unknown prd command "${sub}" (${Object.keys(WORDS).join(", ")})`);
  word(run, { topic, pairs, opts });
}
