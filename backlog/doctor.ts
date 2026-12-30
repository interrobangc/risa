// `doctor`: everything wrong with a backlog that its own files, git, the store and the filing queue
// can show, and the write that fixes what any write would.
import { isAbsolute, relative } from "node:path";
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import * as checks from "./topic-checks.ts";
import * as reg from "./topics.ts";
import { dropFiled, settleStore } from "./inbox/backlog-ingest.ts";
import { isBacklogOnly } from "./inbox/origin.ts";
import { containment } from "./statuses.ts";
import { checkFrozen, current, driftNow, projectStore } from "./storage/homes.ts";
import * as queue from "./storage/queue.ts";
import { showAt } from "./storage/trunk-home.ts";
import { write } from "./storage/write.ts";
import { archivedRows } from "./topic-facts.ts";
import { readText } from "./run.ts";
import type { Copy } from "./storage/homes.ts";
import type { BacklogRun } from "./run.ts";

/** A finding. */
interface Finding {
  id: string;
  problem: string;
  fixable: boolean;
  store?: boolean;
}

/** Store lines filed (their key in an item's note of COPY) but still in the store: the doctor's. */
function storeFindings(run: BacklogRun, copy: Copy): Finding[] {
  const st = run.STORE as { repo: string; file: string };
  const text = projectStore(run).read(st.file);
  if (text === null) return [];
  const archived = copy.archived()?.items ?? [];
  const keys = inboxFmt.inboxKeys([...copy.backlog({ lenient: true }).items, ...archived]);
  return inboxFmt.newInboxEntries(run.form, text).flatMap((e) => {
    const id = keys.get(inboxFmt.lineKey(e));
    return id
      ? [
          {
            id,
            problem: `is filed, but its line ("${inboxFmt.titleFromBullet(e.text).slice(0, 60)}") is still in the inbox store (${st.repo} ${st.file}); ingest removes it${run.PLANNING ? "" : ` once ${id} is on ${run.REMOTE}/${run.TRUNK}`}`,
            fixable: true,
            store: true,
          },
        ]
      : [];
  });
}

/**
 * Local backlog commits not on origin's trunk once origin's trunk config sets
 * `inbox.planning` (a move pulled nowhere here yet): stranded, the doctor's. Fetches
 * origin's trunk first, best effort.
 */
function strandedFindings(run: BacklogRun): Finding[] {
  const { mainCheckout, REMOTE, TRUNK } = run;
  const configRel = relative(mainCheckout, run.configFile);
  if (configRel.startsWith("..") || isAbsolute(configRel)) return [];
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  run.tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK);
  const text = showAt(run, tracking, configRel);
  if (text === null) return [];
  try {
    if (JSON.parse(text).inbox?.planning !== true) return [];
  } catch (e) {
    run.warn(`doctor: ${configRel} on ${REMOTE}/${TRUNK} is not JSON: ${(e as Error).message}`);
    return [];
  }
  const ahead = (run.tryGit(mainCheckout, "rev-list", `${tracking}..refs/heads/${TRUNK}`) ?? "")
    .split("\n")
    .filter(Boolean);
  return ahead
    .filter((sha) => isBacklogOnly(mainCheckout, sha, run.BACKLOG_FILES))
    .map((sha) => ({
      id: sha.slice(0, 7),
      problem: `is a backlog commit ("${run.git(mainCheckout, "log", "-1", "--format=%s", sha)}") not on ${REMOTE}/${TRUNK}, whose backlog moved to the inbox store (${(run.STORE as { repo: string }).repo}): it is stranded; redo it after the pickup (dev-sync)`,
      fixable: false,
    }));
}

/**
 * Everything wrong with the backlog. Each finding is { id, problem, fixable }.
 * Fixable ones (stale statuses, the summary) are what any write repairs.
 */
function findings(run: BacklogRun): Finding[] {
  const { ARCHIVE_NAME, BACKLOG_NAME, PLANNING, STORE, QUEUE_DIR, mainCheckout, inboxFile, git } = run;
  const out: Finding[] = [];
  const copy = current(run);
  const b = copy.backlog({ lenient: true });
  const archived = copy.archived()?.items ?? [];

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
  const rows = fmt.summaryRows(run.form, copy.text);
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
    out.push(...checks.findings(run.form, registry.rows, b.items, archivedRows(run, copy)));
  if (STORE) out.push(...storeFindings(run, copy));
  if (STORE && !PLANNING) out.push(...strandedFindings(run));
  // After storeFindings' fetch: the store commits that wrote the frozen files after the move.
  for (const c of driftNow(run)?.commits ?? [])
    out.push({
      id: c.sha.slice(0, 7),
      problem: `is a store commit ("${c.subject}") that changed the frozen ${c.files.map((w) => (PLANNING as NonNullable<typeof PLANNING>)[w]).join(" and ")} after the move (an older release wrote it); apply it to the hub by hand, then risa backlog to-hub --refreeze`,
      fixable: false,
    });
  for (const e of PLANNING ? queue.refused(QUEUE_DIR) : [])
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
          ...(c.copy.archived()?.items ?? []),
        ]);
        c.storeInbox.text = dropped.text;
        return dropped.gone;
      },
      { lenient: true, storeInbox: true },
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
