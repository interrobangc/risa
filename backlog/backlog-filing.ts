// `risa backlog`'s filing commands (RISA-3903): the six that queue on a moved project (add,
// set, note, claim, release, done), and reopen, hotfix-landed, refresh and commit. Every
// function takes the run (backlog-context.ts) first; backlog-cli.ts loads this module only for
// these commands and the filing queue (backlog-filing-queue.ts), which replays the six.
import * as amend from "./amend.ts";
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import { LookAlikeStop } from "./inbox/inbox-edit.ts";
import { toolCmd } from "../loops/config/config.ts";
import { UsageError } from "./backlog-context.ts";
import { onHubNow, read, ids } from "./backlog-store-io.ts";
import { containment, hotfixNamed, looksLikeNote, refreshStatuses, similarPool } from "./backlog-shared.ts";
import { write } from "./backlog-store-commit.ts";
import { refuseFiling } from "./backlog-topics.ts";
import { followRedirect } from "./topic-rows.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Describe, WriteContext } from "./backlog-store-commit.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;
/** A command's `--` options, as parseArgs gives them. */
export type Opts = Record<string, string | true | undefined>;
/** main's commits naming items (landed-names.ts), loaded only for a claim. */
export type LandedNames = typeof import("./landed-names.ts").landedNames;

/**
 * The item to change: in backlog.md, or with --archived in the archive too
 * (changed in place there; it stays archived). Without the flag an archived
 * id is refused, naming the flag.
 */
const target = (run: BacklogRun, b: Backlog, ctx: WriteContext, id: string, archived: unknown): Item =>
  archived && b.archived?.includes(fmt.normId(run.form, id))
    ? fmt.find(run.form, ctx.archive(), id)
    : fmt.find(run.form, b, id, { archivedFlag: true });

/** Who writes, and the day: a queued entry's when one is run. */
export const by = (run: BacklogRun): { by: string; date: string } => ({ by: run.who(), date: run.today() });

/** "B-1: …", "B-1, B-2, B-3 +2: …" */
const about = (list: string[], what: string): Describe => ({
  ids: list,
  text: `${amend.idList(list)}: ${what}`,
});

/**
 * One of the six queueing commands (add, set, note, claim, release, done): its write, each
 * line it prints through SAY. Returns what the summary of a drain names (an add's id).
 * LANDED: main's commits naming the claimed items, loaded only when the command is a claim.
 */
export function six(
  run: BacklogRun,
  cmd: string,
  pos: string[],
  opts: Opts,
  say: (line: string) => void,
  landed: LandedNames | null,
): string | undefined {
  const { TRUNK, PREFIX, git, here } = run;
  const ctx = () => by(run);
  switch (cmd) {
    case "add": {
      const [type, ...words] = pos;
      if (!type) throw new fmt.BacklogError("usage: add <type> <title…>");
      if (opts.note !== undefined && opts.details !== undefined)
        throw new UsageError("add: --note and --details are one flag; give one");
      const note = (opts.note ?? opts.details) as string | undefined;
      const redirected: { from: string; to: string }[] = [];
      const it = write(
        run,
        "add",
        (item: Item) => ({ ids: [item.id], text: `add ${item.id} (${item.type}) ${item.title}` }),
        (b) => {
          // Under the lock, before anything is written: a stop leaves the backlog as it was.
          // A queued add filed by another command's drain is filed anyway, its look-alikes
          // named in a note, as ingest names them.
          const later = !!run.replaying && !run.replaying.own;
          const matches =
            opts.anyway && !later
              ? []
              : inboxFmt.similarItems(run.form, words.join(" "), similarPool(run, b.items));
          if (matches.length && !later) throw new LookAlikeStop(matches);
          const item = fmt.add(run.form, b, {
            type,
            title: words.join(" "),
            prd: opts.prd as string | undefined,
            status: opts.status as string | undefined,
            note,
            ...ctx(),
          });
          if (opts.notify) fmt.setField(run.form, item, "notify+", String(opts.notify));
          if (matches.length) fmt.addNote(item, { text: looksLikeNote(matches), ...ctx() });
          const asked = item.prd;
          const to = followRedirect(run.config, item);
          if (to) redirected.push({ from: asked, to });
          refuseFiling(run, b.preamble, [item]);
          return item;
        },
      );
      say(`added ${it.id}`);
      for (const r of redirected) say(`${it.id} filed in ${r.to}: the project redirects ${r.from} there`);
      return it.id;
    }
    case "set": {
      const at = pos.findIndex((p) => p.includes("="));
      const list = ids(run, at < 0 ? pos : pos.slice(0, at));
      const given = at < 0 ? [] : pos.slice(at);
      const usage = `usage: set ${run.form.ids.prefix}n… key=value… [--note TEXT] (or note=TEXT)`;
      // A `note=<text>` pair is `--note` (alone too).
      const notePairs = given.filter((p) => p.startsWith("note="));
      if (notePairs.length > 1 || (notePairs.length && opts.note !== undefined))
        throw new fmt.BacklogError(`${usage} (one note)`);
      const note = (notePairs.length ? (notePairs[0] ?? "").slice("note=".length) : opts.note) as
        string | undefined;
      // `waits=` goes first, so `status=blocked` beside it finds it set.
      const pairs = given
        .filter((p) => !p.startsWith("note="))
        .sort((x, y) => Number(!x.startsWith("waits=")) - Number(!y.startsWith("waits=")));
      // `--note` or a `note=` pair alone notes each item (RISA-2135).
      if (!pairs.length && note === undefined) throw new fmt.BacklogError(usage);
      if (note !== undefined && !note.trim()) throw new fmt.BacklogError(`${usage} (--note needs text)`);
      const waits = pairs
        .find((p) => p.startsWith("waits="))
        ?.slice("waits=".length)
        .trim();
      const otherStatus = pairs.find((p) => p.startsWith("status=") && p !== "status=blocked");
      if (waits && otherStatus)
        throw new fmt.BacklogError(`waits=${waits} blocks the item: it can't go with ${otherStatus}`);
      const what = pairs.length
        ? `set ${pairs.join(", ")}${note === undefined ? "" : ", with a note"}`
        : "note";
      // A waiting item into a topic with no PRD row (it would wait unseen, RISA-1291) or a
      // done one (a retired standing topic restarts with it, RISA-1623): refused.
      const filing = pairs.some((p) => p.startsWith("prd="));
      write(run, "set", about(list, what), (b, c) => {
        const changed: Item[] = [];
        for (const id of list) {
          const it = target(run, b, c, id, opts.archived);
          for (const p of pairs) {
            const eq = p.indexOf("=");
            if (eq < 1) throw new fmt.BacklogError(`"${p}" isn't key=value`);
            fmt.setField(run.form, it, p.slice(0, eq), p.slice(eq + 1));
          }
          // An own-project wait must be an item (archived counts), and not this one.
          if (waits && it.waits && run.form.ids.is(it.waits)) {
            if (it.waits === it.id) throw new fmt.BacklogError(`${it.id} can't wait on itself`);
            if (!b.items.some((i) => i.id === it.waits) && !b.archived?.includes(it.waits))
              throw new fmt.BacklogError(`${it.id}: no item ${it.waits} to wait on`);
          }
          // A commit-derived status with no commit is counted by nothing, so its topic never
          // starts (RISA-1473). Checked only when this set touches status or commit: an old
          // item's other fields still set.
          const touches = pairs.some((p) => /^(status|commit)=/.test(p));
          if (touches && fmt.DERIVED.includes(it.status) && !it.commit)
            throw new fmt.BacklogError(
              `${id}: status ${it.status} follows from a commit; use ${toolCmd.backlog} done ${id}, or set commit= too, or leave it triaged`,
            );
          if (note !== undefined) fmt.addNote(it, { text: note, ...ctx() });
          changed.push(it);
        }
        if (filing) refuseFiling(run, b.preamble, changed);
      });
      say(`updated ${list.join(", ")}`);
      return undefined;
    }
    case "note": {
      // The first word is the id; more ids follow only in the B-n form, so a note can start with a number.
      let n = 1;
      while (n < pos.length && run.form.ids.is(pos[n] ?? "")) n++;
      const list = ids(run, pos.slice(0, n));
      const text = pos.slice(n).join(" ");
      if (!text.trim())
        throw new fmt.BacklogError(`usage: note ${run.form.ids.prefix}n [${run.form.ids.prefix}n…] <text…>`);
      write(
        run,
        "note",
        about(list, "note"),
        (b, c) => {
          for (const id of list) fmt.addNote(target(run, b, c, id, opts.archived), { text, ...ctx() });
        },
        { input: text },
      );
      say(`noted ${list.join(", ")}`);
      return undefined;
    }
    case "claim": {
      const owner = (opts.as as string | undefined) ?? run.myBranch();
      if (!owner || owner === TRUNK)
        throw new fmt.BacklogError(
          `claim from your ${PREFIX.prd} or ${PREFIX.plan} branch, or pass --as OWNER`,
        );
      const list = ids(run, pos);
      write(run, "claim", about(list, `claimed by ${owner}`), (b) => {
        const items = list.map((id) => fmt.find(run.form, b, id));
        // All or nothing: name every conflict before changing anything.
        const taken = items.filter((it) => it.owner && it.owner !== owner && !opts.force);
        if (taken.length)
          throw new fmt.BacklogError(
            `${taken.map((it) => `${it.id} is already claimed by ${it.owner}`).join(", ")}; ` +
              `nothing claimed (pass --force to take ${taken.length === 1 ? "it" : "them"})`,
          );
        for (const it of items) fmt.claim(it, owner, !!opts.force);
      });
      // A commit on main naming an item may mean it is already fixed (RISA-1734): warn, never refuse.
      for (const [id, hits] of landed?.(here, list) ?? [])
        for (const h of hits)
          say(
            `${id}: main already has ${h.sha} "${h.subject}"; check it still reproduces before building it`,
          );
      for (const id of list) say(`${id} claimed by ${owner}`);
      return undefined;
    }
    case "release": {
      const list = ids(run, pos);
      write(run, "release", about(list, "released"), (b) => {
        for (const id of list) fmt.release(fmt.find(run.form, b, id));
      });
      return undefined;
    }
    case "done": {
      // A queued done carries the commit resolved when it was queued (run in another folder later).
      const full =
        run.replaying?.commit ??
        git(here, "rev-parse", `${(opts.commit as string | undefined) ?? "HEAD"}^{commit}`);
      run.doneCommit = full;
      const sha = git(here, "rev-parse", "--short", full);
      const list = ids(run, pos);
      // Given or defaulted: read from the arguments, which a queued entry keeps (its `commit`
      // is set either way).
      const given = opts.commit !== undefined;
      const kept = write(
        run,
        "done",
        (k: { id: string; sha: string }[]) => {
          const set = list.filter((id) => !k.some((x) => x.id === id));
          return {
            ids: list,
            text: [
              ...(set.length ? [`${amend.idList(set)}: ready at ${sha}`] : []),
              ...(k.length ? [`${amend.idList(k.map((x) => x.id))}: already landed, kept`] : []),
            ].join("; "),
          };
        },
        (b, c) => {
          const items = list.map((id) => target(run, b, c, id, opts.archived));
          // An item already landed (`land` recorded its commit) keeps that commit: the default
          // is only this worktree's HEAD (RISA-3701). Git says so, whatever status is stored.
          const asReady = items.map((it) => ({ ...it, status: "ready" }));
          const status = containment(run, false);
          if (!given) status.prime(asReady);
          const already: { id: string; sha: string }[] = [];
          for (const [i, it] of items.entries()) {
            const now = given ? "ready" : status(asReady[i] as Item);
            if (now !== "ready") already.push({ id: it.id, sha: it.commit as string });
            else it.commit = sha;
            it.status = now;
          }
          return already;
        },
      );
      const set = list.filter((id) => !kept.some((k) => k.id === id));
      if (set.length) say(`${set.join(", ")} ready at ${sha}`);
      for (const k of kept) say(`${k.id} already landed at ${k.sha}: kept (--commit <sha> replaces it)`);
      return undefined;
    }
  }
  throw new fmt.BacklogError(`unknown command "${cmd}"`);
}

/** `reopen B-n --why <text>`: a finished item (archived too: moved back) to triaged. */
export function reopen(run: BacklogRun, pos: string[], opts: Opts): void {
  const usage = `usage: reopen ${run.form.ids.prefix}n --why <text>`;
  const why = opts.why;
  if (pos.length !== 1 || typeof why !== "string" || !why.trim()) throw new fmt.BacklogError(usage);
  const [id = ""] = ids(run, pos);
  write(run, "reopen", about([id], "reopen"), (b, c) => {
    if (b.archived?.includes(id)) fmt.unarchive(run.form, b, c.archive(), id);
    fmt.reopen(run.form, b, id, { why, ...by(run) });
  });
  console.log(`reopened ${id}`);
}

/** `hotfix-landed <branch> <tip>` (RISA-1744): a landed hotfix's named in-progress items, whatever topic owns them. */
export function hotfixLanded(run: BacklogRun, pos: string[]): void {
  const [branch, tip] = pos;
  if (!branch || !tip || pos.length > 2)
    throw new fmt.BacklogError(`usage: ${toolCmd.backlog} hotfix-landed <branch> <tip>`);
  const named = hotfixNamed(run, tip);
  const some = read(run).items.some((it) => it.status === "in-progress" && named.has(it.id));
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
