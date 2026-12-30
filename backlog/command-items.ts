// `risa backlog`'s words on items, each printing what it did or found: list, show, reopen, archive,
// and those a landing or a person runs on the whole backlog. The six that queue are changes.ts's.
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import { ids } from "./arguments.ts";
import { about } from "./changes.ts";
import { by } from "./run.ts";
import { containment, hotfixNamed, refreshStatuses } from "./statuses.ts";
import { current, onHubNow } from "./storage/homes.ts";
import { heldOrderRefusal, refuseFiling, refuseHeldOrder, topicRefusal } from "./topic-facts.ts";
import { followRedirect } from "./topic-rows.ts";
import { write } from "./storage/write.ts";
import type { Opts } from "./arguments.ts";
import type { BacklogRun } from "./run.ts";
import type { Copy } from "./storage/homes.ts";
import type { WriteContext } from "./storage/write.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;

/** `list`'s rows: the items of COPY that OPTS' filters keep, each with its status from git. */
export function listedItems(run: BacklogRun, opts: Opts, copy: Copy = current(run)) {
  const items = [
    ...copy.backlog().items,
    ...(opts.all ? (copy.archive()?.items ?? []).map((i) => ({ ...i, archived: true })) : []),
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
  const copy = current(run);
  let it: Item;
  let archived = false;
  try {
    it = fmt.find(run.form, copy.backlog(), id);
  } catch (e) {
    const archive = copy.archive();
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
function archiveFinished(run: BacklogRun, b: Backlog, ctx: WriteContext, wanted: string[] = []): Item[] {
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
        `${it.id} is already in ${run.ARCHIVE_NAME} (run ${run.form.tool.backlog} doctor)`,
      );
    archive.items.push(it);
  }
  b.items = b.items.filter((i) => !done.includes(i));
  const gone = done.map((i) => i.id);
  ctx.inbox.edit = (text: string) => inboxFmt.removeInboxEntries(run.form, text, gone);
  return done;
}

/** `archive [B-n…]`: landed, staging, live and dropped items (with ids only those) to the archive. */
export function archive(run: BacklogRun, pos: string[]): void {
  const wanted = pos.length ? ids(run, pos) : [];
  const moved = write(
    run,
    "archive",
    (items: { id: string }[]) => ({
      ids: items.map((i) => i.id),
      text: `archive ${items.length} finished item${items.length === 1 ? "" : "s"}`,
    }),
    (b, c) => archiveFinished(run, b, c, wanted),
  );
  console.log(
    moved.length
      ? `archived ${moved.length} to ${run.ARCHIVE_NAME}: ${moved.map((i) => i.id).join(", ")}`
      : "nothing to archive",
  );
}

/**
 * `reopen B-n --why <text> [--prd P]`: a finished item (archived too: moved back) to triaged, in topic
 * P when given, which must be one that takes waiting items. The lines it prints. With `or-inbox` (a
 * report's filing) and no P, one whose own topic takes no work goes to the inbox. One that carries an
 * order of the user's never goes back into a topic on hold.
 */
export function reopen(run: BacklogRun, pos: string[], opts: Opts): string[] {
  const usage = `usage: reopen ${run.form.ids.prefix}n --why <text> [--prd <topic>]`;
  const why = opts.why;
  const prd = opts.prd as string | undefined;
  if (pos.length !== 1 || typeof why !== "string" || !why.trim()) throw new fmt.BacklogError(usage);
  const [id = ""] = ids(run, pos);
  let topic = "";
  write(run, "reopen", about([id], "reopen"), (b, c) => {
    if (b.archived?.includes(id)) fmt.unarchive(run.form, b, c.archive(), id);
    const it = fmt.reopen(run.form, b, id, { why, prd, ...by(run) });
    if (opts.notify) fmt.setField(run.form, it, "notify+", String(opts.notify));
    if (prd === undefined && !opts["or-inbox"]) return refuseHeldOrder(run, b.preamble, [it]);
    followRedirect(run.config, it);
    const refused = () => {
      if (topicRefusal(run, b.preamble, it.prd, c.copy)) return true;
      const held = heldOrderRefusal(run, b.preamble, [it]);
      if (held) run.warn(`${id} goes to the inbox: ${held}`);
      return Boolean(held);
    };
    if (prd === undefined && (!it.prd || refused())) {
      fmt.setField(run.form, it, "status", "inbox");
      it.prd = "";
    } else {
      refuseFiling(run, b.preamble, [it], c.copy);
      refuseHeldOrder(run, b.preamble, [it]);
    }
    topic = it.prd || "the inbox, for triage";
  });
  return [`reopened ${id}${topic ? ` in ${topic}` : ""}`];
}

/** `hotfix-landed <branch> <tip>` (RISA-1744): a landed hotfix's named in-progress items, whatever topic owns them. */
export function hotfixLanded(run: BacklogRun, pos: string[]): void {
  const [branch, tip] = pos;
  if (!branch || !tip || pos.length > 2)
    throw new fmt.BacklogError(`usage: ${run.form.tool.backlog} hotfix-landed <branch> <tip>`);
  const named = hotfixNamed(run, tip);
  const some = current(run)
    .backlog()
    .items.some((it) => it.status === "in-progress" && named.has(it.id));
  const done: string[] = some
    ? write(
        run,
        "hotfix-landed",
        (list: string[]) => ({ ids: list, text: `${amend.idList(list)}: landed by ${branch}` }),
        (b) => fmt.landNamed(b, named, branch, by(run)),
      )
    : [];
  console.log(`landed: ${done.length ? done.join(", ") : "none"}`);
}

/** `refresh [--no-fetch]`: the derived statuses written. */
export function refresh(run: BacklogRun, opts: Opts): void {
  const changed = write(run, "refresh", { ids: [], text: "refresh derived statuses" }, (b) =>
    refreshStatuses(run, b, !opts["no-fetch"]),
  );
  console.log(changed.length ? changed.join("\n") : "no status changes");
}

/** `commit [message]`: hand edits of the files committed (nothing on the hub or in the store). */
export function commit(run: BacklogRun, pos: string[]): void {
  if (onHubNow(run, { fetch: true })) return console.log("nothing to commit: the backlog is on the hub");
  if (run.PLANNING)
    return console.log(`nothing to commit: the backlog is in the inbox store (${run.PLANNING.repo})`);
  write(run, "commit", { ids: [], text: pos.join(" ") || "hand edits" }, (_b, c) => {
    c.commitHandEdits = true;
  });
  console.log("committed");
}
