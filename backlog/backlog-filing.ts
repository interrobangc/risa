// `risa backlog`'s filing commands: the six that queue on a moved project (add, set, note, claim,
// release, done), each as a plan, and reopen, hotfix-landed, refresh and commit. Every function
// takes the run (backlog-context.ts) first; backlog-cli.ts loads this module only for these
// commands and for the filing queue (storage/drain.ts), which runs the plan of each entry.
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import { LookAlikeStop } from "./inbox/inbox-edit.ts";
import { toolCmd } from "../loops/config/config.ts";
import { UsageError } from "./backlog-context.ts";
import { ids } from "./arguments.ts";
import { current, onHubNow } from "./storage/homes.ts";
import { containment, hotfixNamed, looksLikeNote, refreshStatuses, similarPool } from "./backlog-shared.ts";
import { write } from "./storage/write.ts";
import { refuseFiling } from "./backlog-topics.ts";
import { followRedirect } from "./topic-rows.ts";
import type { BacklogRun } from "./backlog-context.ts";
import type { Opts } from "./arguments.ts";
import type { Change, Describe, WriteContext } from "./storage/write.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;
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

/** Who writes, and the day. */
export const by = (run: BacklogRun): { by: string; date: string } => ({ by: run.who(), date: run.today() });

/** "B-1: …", "B-1, B-2, B-3 +2: …" */
const about = (list: string[], what: string): Describe => ({
  ids: list,
  text: `${amend.idList(list)}: ${what}`,
});

/** P, its result's type kept between its parts. */
const typed = <T>(p: Plan<T>): Plan => p;

/** One of the six worked out from its words, nothing written yet: a queued command's words are checked by making it. */
export interface Plan<T = any> extends Change<T> {
  /** The lines the command prints once RESULT is written. */
  lines: (result: T) => string[];
  /** The id an add made. */
  added?: (result: T) => string;
  /** The commit a `done` resolved, in full. */
  commit?: string;
}

/** What a queued entry's plan is made with. */
export interface Queued {
  /** The commit its `done` resolved when it was queued: it may run in another folder later. */
  commit?: string | null;
  /**
   * Filed by another command's drain, its own gone: no one is there to hear of a look-alike, so an
   * add is filed anyway, its look-alikes named in a note, as ingest names them.
   */
  late?: boolean;
}

/**
 * The plan of CMD, one of the six queueing commands. Refused here: what its words alone show
 * wrong. LANDED: main's commits naming the claimed items, loaded only when the command run is a
 * claim.
 */
export function planOf(
  run: BacklogRun,
  cmd: string,
  pos: string[],
  opts: Opts,
  landed: LandedNames | null,
  { commit, late = false }: Queued = {},
): Plan {
  const { TRUNK, PREFIX, git, here } = run;
  const ctx = () => by(run);
  switch (cmd) {
    case "add": {
      const [type, ...words] = pos;
      if (!type) throw new fmt.BacklogError("usage: add <type> <title…>");
      if (opts.note !== undefined && opts.details !== undefined)
        throw new UsageError("add: --note and --details are one flag; give one");
      const title = words.join(" ");
      return typed<{ item: Item; redirected: { from: string; to: string } | null }>({
        tool: "add",
        describe: ({ item }) => ({ ids: [item.id], text: `add ${item.id} (${item.type}) ${item.title}` }),
        change: (b, c) => {
          // Before anything is changed: a stop leaves the backlog as it was.
          const matches =
            opts.anyway && !late
              ? []
              : inboxFmt.similarItems(run.form, title, similarPool(run, b.items, c.copy));
          if (matches.length && !late) throw new LookAlikeStop(matches);
          const item = fmt.add(run.form, b, {
            type,
            title,
            prd: opts.prd as string | undefined,
            status: opts.status as string | undefined,
            note: (opts.note ?? opts.details) as string | undefined,
            ...ctx(),
          });
          if (opts.notify) fmt.setField(run.form, item, "notify+", String(opts.notify));
          if (matches.length) fmt.addNote(item, { text: looksLikeNote(matches), ...ctx() });
          const from = item.prd;
          const to = followRedirect(run.config, item);
          refuseFiling(run, b.preamble, [item], c.copy);
          return { item, redirected: to ? { from, to } : null };
        },
        lines: ({ item, redirected: r }) => [
          `added ${item.id}`,
          ...(r ? [`${item.id} filed in ${r.to}: the project redirects ${r.from} there`] : []),
        ],
        added: ({ item }) => item.id,
      });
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
      return typed<void>({
        tool: "set",
        describe: about(list, what),
        change: (b, c) => {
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
          if (filing) refuseFiling(run, b.preamble, changed, c.copy);
        },
        lines: () => [`updated ${list.join(", ")}`],
      });
    }
    case "note": {
      // The first word is the id; more ids follow only in the B-n form, so a note can start with a number.
      let n = 1;
      while (n < pos.length && run.form.ids.is(pos[n] ?? "")) n++;
      const list = ids(run, pos.slice(0, n));
      const text = pos.slice(n).join(" ");
      if (!text.trim())
        throw new fmt.BacklogError(`usage: note ${run.form.ids.prefix}n [${run.form.ids.prefix}n…] <text…>`);
      return typed<void>({
        tool: "note",
        describe: about(list, "note"),
        change: (b, c) => {
          for (const id of list) fmt.addNote(target(run, b, c, id, opts.archived), { text, ...ctx() });
        },
        opts: { input: text },
        lines: () => [`noted ${list.join(", ")}`],
      });
    }
    case "claim": {
      const owner = (opts.as as string | undefined) ?? run.myBranch();
      if (!owner || owner === TRUNK)
        throw new fmt.BacklogError(
          `claim from your ${PREFIX.prd} or ${PREFIX.plan} branch, or pass --as OWNER`,
        );
      const list = ids(run, pos);
      return typed<void>({
        tool: "claim",
        describe: about(list, `claimed by ${owner}`),
        change: (b) => {
          const items = list.map((id) => fmt.find(run.form, b, id));
          // All or nothing: name every conflict before changing anything.
          const taken = items.filter((it) => it.owner && it.owner !== owner && !opts.force);
          if (taken.length)
            throw new fmt.BacklogError(
              `${taken.map((it) => `${it.id} is already claimed by ${it.owner}`).join(", ")}; ` +
                `nothing claimed (pass --force to take ${taken.length === 1 ? "it" : "them"})`,
            );
          for (const it of items) fmt.claim(it, owner, !!opts.force);
        },
        lines: () => [
          // A commit on main naming an item may mean it is already fixed (RISA-1734): warn, never refuse.
          ...[...(landed?.(here, list) ?? [])].flatMap(([id, hits]) =>
            hits.map(
              (h) =>
                `${id}: main already has ${h.sha} "${h.subject}"; check it still reproduces before building it`,
            ),
          ),
          ...list.map((id) => `${id} claimed by ${owner}`),
        ],
      });
    }
    case "release": {
      const list = ids(run, pos);
      return typed<void>({
        tool: "release",
        describe: about(list, "released"),
        change: (b) => {
          for (const id of list) fmt.release(fmt.find(run.form, b, id));
        },
        lines: () => [],
      });
    }
    case "done": {
      const full =
        commit ?? git(here, "rev-parse", `${(opts.commit as string | undefined) ?? "HEAD"}^{commit}`);
      const sha = git(here, "rev-parse", "--short", full);
      const list = ids(run, pos);
      // Given or defaulted: read from the arguments, which a queued entry keeps (its `commit`
      // is set either way).
      const given = opts.commit !== undefined;
      type Kept = { id: string; sha: string }[];
      const setIn = (kept: Kept) => list.filter((id) => !kept.some((k) => k.id === id));
      return typed<Kept>({
        tool: "done",
        describe: (kept) => {
          const set = setIn(kept);
          return {
            ids: list,
            text: [
              ...(set.length ? [`${amend.idList(set)}: ready at ${sha}`] : []),
              ...(kept.length ? [`${amend.idList(kept.map((k) => k.id))}: already landed, kept`] : []),
            ].join("; "),
          };
        },
        change: (b, c) => {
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
        lines: (kept) => [
          ...(setIn(kept).length ? [`${setIn(kept).join(", ")} ready at ${sha}`] : []),
          ...kept.map((k) => `${k.id} already landed at ${k.sha}: kept (--commit <sha> replaces it)`),
        ],
        commit: full,
      });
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
