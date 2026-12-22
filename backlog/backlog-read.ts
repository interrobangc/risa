// `risa backlog`'s read commands (RISA-3903): list, show, the archive of finished items,
// the findings and the doctor that fixes them. Every function takes the run
// (backlog-context.ts) first.
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import * as reg from "./topics.ts";
import * as checks from "./topic-checks.ts";
import { toolCmd } from "../loops/config/config.ts";
import { archiveNow, backlogNow, checkFrozen, driftNow, read, readArchive } from "./backlog-store-io.ts";
import {
  archivedRows,
  containment,
  refreshStatuses,
  storeFindings,
  strandedFindings,
  type Finding,
} from "./backlog-shared.ts";
import { write, type WriteContext } from "./backlog-store-commit.ts";
import { dropFiled, settleStore } from "./inbox/backlog-ingest.ts";
import { readText, type BacklogRun } from "./backlog-context.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;
/** The command line's flags (parseArgs). */
type Opts = Record<string, string | true | undefined>;

/** `list`'s rows: the items OPTS' filters keep, each with its status from git. */
export function listedItems(run: BacklogRun, opts: Opts) {
  const items = [
    ...read(run).items,
    ...(opts.all ? (readArchive(run)?.items ?? []).map((i) => ({ ...i, archived: true })) : []),
  ];
  const status = containment(run, false);
  status.prime(items);
  return items
    .map((i) => ({ ...i, status: status(i) }))
    .filter((i) => opts.all || !["live", "dropped"].includes(i.status))
    .filter((i) => !opts.prd || i.prd === opts.prd)
    .filter((i) => !opts.status || i.status === opts.status)
    .filter((i) => !opts.type || i.type === opts.type)
    .filter((i) => !opts.owner || i.owner === opts.owner);
}

export function list(run: BacklogRun, opts: Opts): void {
  const rows = listedItems(run, opts);
  if (opts.json)
    return console.log(JSON.stringify(opts.notes ? rows : rows.map(({ notes: _notes, ...r }) => r)));
  const w = (k: "id" | "type" | "status" | "prd" | "owner", min: number) =>
    Math.max(min, ...rows.map((r) => r[k].length));
  const ws = {
    id: w("id", 4),
    type: w("type", 4),
    status: w("status", 6),
    prd: w("prd", 3),
    owner: w("owner", 5),
  };
  const line = (
    r: Record<"id" | "type" | "status" | "prd" | "owner" | "title", string> & { waits?: string },
  ) =>
    [
      r.id.padEnd(ws.id),
      r.type.padEnd(ws.type),
      r.status.padEnd(ws.status),
      r.prd.padEnd(ws.prd),
      r.owner.padEnd(ws.owner),
      r.waits ? `waits on ${r.waits} · ${r.title}` : r.title,
    ].join("  ");
  console.log(line({ id: "ID", type: "TYPE", status: "STATUS", prd: "PRD", owner: "OWNER", title: "TITLE" }));
  for (const r of rows) console.log(line(r));
  if (!rows.length) console.log("(no items)");
}

export function show(run: BacklogRun, id: string): void {
  let it: Item;
  let archived = false;
  try {
    it = fmt.find(run.form, read(run), id);
  } catch (e) {
    const archive = readArchive(run);
    if (!archive || !archive.items.some((i) => i.id === fmt.normId(run.form, id))) throw e;
    it = fmt.find(run.form, archive, id);
    archived = true;
  }
  const status = containment(run, false)(it);
  console.log(`${it.id} · ${it.type} · ${it.title}${archived ? ` (archived in ${run.ARCHIVE_NAME})` : ""}`);
  for (const f of fmt.FIELDS.filter((f) => f !== "waits" || it.waits))
    console.log(
      `  ${f}: ${f === "status" && status !== it.status ? `${status} (file says ${it.status})` : it[f as keyof Item]}`,
    );
  for (const f of fmt.OPTIONAL_FIELDS) if (it[f as keyof Item]) console.log(`  ${f}: ${it[f as keyof Item]}`);
  if (it.notes) console.log(`\n${it.notes}`);
}

/**
 * Move finished items (landed, staging, live, dropped, by their status from
 * git) to the archive with their notes, and their bullets out of the inbox.
 * With `wanted` ids, only those; one that isn't finished refuses them all.
 */
export function archiveFinished(
  run: BacklogRun,
  b: Backlog,
  ctx: WriteContext,
  wanted: string[] = [],
): Item[] {
  refreshStatuses(run, b);
  const named = wanted.map((id) => fmt.find(run.form, b, id));
  const open = named.filter((i) => !fmt.FINISHED.includes(i.status));
  if (open.length)
    throw new fmt.BacklogError(
      `${open.map((i) => `${i.id} is ${i.status}`).join(", ")}, not finished; nothing archived`,
    );
  const done = wanted.length ? named : b.items.filter((i) => fmt.FINISHED.includes(i.status));
  if (!done.length) return [];
  const archive = ctx.archive();
  for (const it of done) {
    if (archive.items.some((a) => a.id === it.id))
      throw new fmt.BacklogError(
        `${it.id} is already in ${run.ARCHIVE_NAME} (run ${toolCmd.backlog} doctor)`,
      );
    archive.items.push(it);
  }
  b.items = b.items.filter((i) => !done.includes(i));
  const gone = done.map((i) => i.id);
  ctx.inbox.edit = (text: string) => inboxFmt.removeInboxEntries(run.form, text, gone);
  return done;
}

/**
 * Everything wrong with the backlog. Each finding is { id, problem, fixable }.
 * Fixable ones (stale statuses, the summary) are what any write repairs.
 */
export function findings(run: BacklogRun): Finding[] {
  const { ARCHIVE_NAME, BACKLOG_NAME, PLANNING, STORE, QUEUE_DIR, mainCheckout, inboxFile, git, queueing } =
    run;
  const out: Finding[] = [];
  const text = backlogNow(run);
  const b = fmt.parse(run.form, text, { lenient: true });
  const archiveText = archiveNow(run);
  const archive = archiveText === null ? null : fmt.parse(run.form, archiveText, { lenient: true });
  const archived = archive?.items ?? [];

  for (const id of fmt.duplicateIds(b.items))
    out.push({ id, problem: `appears more than once in ${BACKLOG_NAME}`, fixable: false });
  for (const id of fmt.duplicateIds(archived))
    out.push({ id, problem: `appears more than once in ${ARCHIVE_NAME}`, fixable: false });
  const archivedIds = new Set(archived.map((i) => i.id));
  for (const it of b.items)
    if (archivedIds.has(it.id))
      out.push({ id: it.id, problem: `is in both ${BACKLOG_NAME} and ${ARCHIVE_NAME}`, fixable: false });

  // Inbox tags: each must name an item that came from that bullet, once (a trunk check:
  // with inbox.planning the inbox is the store's).
  const inboxText = PLANNING ? null : readText(inboxFile);
  if (inboxText !== null) {
    const all = [...b.items, ...archived];
    const tagged = new Map();
    for (const e of inboxFmt.parseInbox(run.form, inboxText)) {
      if (!e.id) continue;
      const where = `inbox line ${e.line + 1} ("${inboxFmt.titleFromBullet(e.text).slice(0, 60)}")`;
      if (tagged.has(e.id))
        out.push({
          id: e.id,
          problem: `tags both inbox lines ${tagged.get(e.id)} and ${e.line + 1}`,
          fixable: false,
        });
      else tagged.set(e.id, e.line + 1);
      const it = all.find((i) => i.id === e.id);
      if (!it)
        out.push({
          id: e.id,
          problem: `${where} is tagged with it, but there's no such item`,
          fixable: false,
        });
      else if (!inboxFmt.titleFromEntry(e, it))
        out.push({
          id: e.id,
          problem: `${where} is tagged with it, but its title ("${it.title.slice(0, 60)}") didn't come from that line`,
          fixable: false,
        });
    }
  }

  // Statuses worked out from git.
  const status = containment(run, false);
  status.prime(b.items);
  const branches = new Set(
    git(mainCheckout, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean),
  );
  for (const it of b.items) {
    const s = status(it);
    if (s !== it.status)
      out.push({ id: it.id, problem: `status says ${it.status}, but git says ${s}`, fixable: true });
    if (it.owner && !fmt.FINISHED.includes(s) && !branches.has(it.owner))
      out.push({
        id: it.id,
        problem: `is ${s}, owned by ${it.owner}, which isn't a branch any more`,
        fixable: false,
      });
  }

  // The summary against the items (as written: stale statuses are reported above).
  const rows = fmt.summaryRows(run.form, text);
  const rowIds = new Set(rows.map((r) => r.id));
  const itemIds = new Set(b.items.map((i) => i.id));
  for (const r of rows)
    if (!itemIds.has(r.id))
      out.push({ id: r.id, problem: "is in the summary but has no item", fixable: true });
  for (const it of b.items)
    if (!rowIds.has(it.id)) out.push({ id: it.id, problem: "has no row in the summary", fixable: true });
  const expected = new Map(fmt.expectedSummaryRows(run.form, b).map((r) => [r.id, r.row]));
  const differ = rows.filter((r) => expected.has(r.id) && expected.get(r.id) !== r.row).map((r) => r.id);
  if (differ.length)
    out.push({
      id: differ.length === 1 ? differ[0] : `${differ.length} items`,
      problem: `summary row${differ.length === 1 ? "" : "s"} out of date${differ.length > 1 ? ` (${differ.slice(0, 8).join(", ")}${differ.length > 8 ? ", …" : ""})` : ""}`,
      fixable: true,
    });

  // The PRD registry (an old prose table is no one's to check).
  const registry = reg.parseRegistry(run.form, b.preamble);
  if (registry.format === "new")
    out.push(...checks.findings(run.form, registry.rows, b.items, archivedRows(run)));
  if (STORE) out.push(...storeFindings(run));
  if (STORE && !PLANNING) out.push(...strandedFindings(run));
  // After storeFindings' fetch: the store commits that wrote the frozen files after the move.
  for (const c of driftNow(run)?.commits ?? [])
    out.push({
      id: c.sha.slice(0, 7),
      problem: `is a store commit ("${c.subject}") that changed the frozen ${c.files.map((w) => (PLANNING as NonNullable<typeof PLANNING>)[w]).join(" and ")} after the move (an older release wrote it); apply it to the hub by hand, then risa backlog to-hub --refreeze`,
      fixable: false,
    });
  for (const e of queueing?.refused(QUEUE_DIR) ?? [])
    out.push({
      id: `f${e.n}`,
      problem: `was queued while the hub was down, then refused on ${String(e.refusedAt).slice(0, 10)}: ${e.argv.join(" ")} (${e.refused}); it goes 7 days after`,
      fixable: false,
    });
  return out;
}

export function doctor(run: BacklogRun, fix: boolean): void {
  const { PLANNING, STORE } = run;
  let found = findings(run);
  checkFrozen(run);
  if (fix && found.some((f) => f.fixable)) {
    const n = found.filter((f) => f.fixable).length;
    // With inbox.planning, the store inbox's filed lines go in the same store commit.
    const gone = write(
      run,
      "doctor",
      { ids: [], text: `doctor: fix ${n} finding${n === 1 ? "" : "s"} (statuses, summary)` },
      (b, c) => {
        if (!PLANNING || !c.storeInbox) return 0;
        const dropped = dropFiled(run.form, c.storeInbox.text, [
          ...b.items,
          ...(readArchive(run, { lenient: true })?.items ?? []),
        ]);
        c.storeInbox.text = dropped.text;
        return dropped.gone;
      },
      { lenient: true },
    );
    if (PLANNING && gone) {
      const st = STORE as { repo: string; file: string };
      console.log(`removed ${gone} filed line${gone === 1 ? "" : "s"} from ${st.repo} ${st.file}`);
    } else if (!PLANNING && found.some((f) => f.store))
      for (const line of settleStore(run)) console.log(line);
    console.log(`fixed ${n}`);
    found = findings(run);
  }
  for (const f of found) console.log(`${f.id}  ${f.problem}${f.fixable && !fix ? " (--fix)" : ""}`);
  if (!found.length) return console.log("backlog ok");
  console.log(`${found.length} finding${found.length === 1 ? "" : "s"}`);
  process.exitCode = 1;
}
