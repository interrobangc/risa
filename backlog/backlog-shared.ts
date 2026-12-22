// What several of `risa backlog`'s command groups call (RISA-3903): the statuses from git,
// the look-alike pool and the inbox's filing, the archive's PRD rows, and the findings the
// doctor and the store code share. Every function takes the run (backlog-context.ts) first.
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import * as checks from "./topic-checks.ts";
import { isAbsolute, relative } from "node:path";
import { isBacklogOnly } from "./inbox/origin.ts";
import { projectStore } from "./storage/homes.ts";
import { showAt } from "./storage/trunk-home.ts";
import type { Copy } from "./storage/homes.ts";
import type { BacklogRun } from "./backlog-context.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;
type Branch = "dev" | "staging" | "main";
/** A doctor's finding. */
export interface Finding {
  id: string;
  problem: string;
  fixable: boolean;
  store?: boolean;
}

// ---- deriving statuses from git -------------------------------------------

/** An item's status from git, and the batch lookup to make first. */
export interface Status {
  (it: Item): string;
  prime: (items: Item[]) => void;
}

/**
 * A function from an item to its status, worked out from which branches
 * contain its commit (`fetch` updates the remote copies first). Batched: one
 * `rev-list` per branch and one lookup for every commit, so a write stays fast.
 */
export function containment(run: BacklogRun, fetch: boolean): Status {
  const { REMOTE, TRUNK, mainCheckout } = run;
  if (fetch) {
    run.tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK, "staging", "main");
    run.remoteSeen = null;
  }
  // The remote copies there are, in one read per command, made only when an item's commit is
  // looked up (RISA-3645); a fetch reads them again.
  const ref = (b: string): string => {
    run.remoteSeen ??= new Map(
      (
        run.tryGit(
          mainCheckout,
          "for-each-ref",
          "--format=%(refname) %(objectname)",
          `refs/remotes/${REMOTE}/staging`,
          `refs/remotes/${REMOTE}/main`,
        ) ?? ""
      )
        .split("\n")
        .map((l): [string, string] => [l.split(" ")[0] ?? "", l.split(" ")[1] ?? ""]),
    );
    return run.remoteSeen.has(`refs/remotes/${REMOTE}/${b}`) ? `${REMOTE}/${b}` : b;
  };
  const refs: Record<string, string> = {};
  const refOf = (b: Branch): string => (refs[b] ??= b === "dev" ? TRUNK : ref(b));
  const reach: Record<string, Set<string> | undefined> = {};
  /** The commits of each list read, by its tip: rev-list prints that first. */
  const byTip = new Map<string, Set<string>>();
  const reachable = (r: string): Set<string> => {
    // A remote copy at a tip already listed (the trunk's, once pushed) holds the same commits.
    reach[r] ??= byTip.get(run.remoteSeen?.get(`refs/remotes/${r}`) ?? "");
    if (!reach[r]) {
      let out = "";
      try {
        out = run.gitRaw(mainCheckout, ["rev-list", r, "--"]);
      } catch {
        // no such branch here: it contains nothing
      }
      const shas = out.split("\n").filter(Boolean);
      reach[r] = new Set(shas);
      if (shas[0]) byTip.set(shas[0], reach[r]);
    }
    return reach[r];
  };
  /** short sha → full sha (null: not a commit here) */
  const full = new Map<string, string | null>();
  const resolve = (shas: string[]): void => {
    const todo = [...new Set(shas)].filter((s) => !full.has(s));
    if (!todo.length) return;
    const out = run
      .gitRaw(mainCheckout, ["cat-file", "--batch-check"], {
        input: todo.map((s) => `${s}^{commit}`).join("\n") + "\n",
      })
      .split("\n");
    todo.forEach((s, i) => {
      const m = /^([0-9a-f]{40,64}) commit /.exec(out[i] ?? "");
      full.set(s, m ? (m[1] ?? null) : null);
    });
  };
  const status = ((it: Item): string => {
    if (!it.commit || !fmt.DERIVED.includes(it.status) || !/^[0-9a-f]{4,64}$/i.test(it.commit))
      return it.status;
    resolve([it.commit]);
    const sha = full.get(it.commit);
    if (!sha) return it.status;
    return fmt.derive(it, {
      dev: reachable(refOf("dev")).has(sha),
      staging: reachable(refOf("staging")).has(sha),
      main: reachable(refOf("main")).has(sha),
    });
  }) as Status;
  /** Resolve every item's commit in one call before asking item by item. */
  status.prime = (items) =>
    resolve(
      items
        .filter((i) => i.commit && fmt.DERIVED.includes(i.status) && /^[0-9a-f]{4,64}$/i.test(i.commit))
        .map((i) => i.commit),
    );
  return status;
}

/**
 * The ids a landed branch's commit subjects name (RISA-1744), each with the short sha of the
 * newest commit naming it: the merge on the trunk's first-parent line whose other parent is
 * TIP, and the commits it brought (TIP's, not its first parent's). TIP not merged: none.
 */
export function hotfixNamed(run: BacklogRun, tip: string): Map<string, string> {
  const { mainCheckout } = run;
  const named = new Map<string, string>();
  const full = run.tryGit(mainCheckout, "rev-parse", "--verify", "--quiet", `${tip}^{commit}`);
  if (!full) return named;
  // The first-parent line first; then the whole history, for a merge that sits behind a
  // dev-sync reconciliation merge's second parent (RISA-1828).
  const mergeOf = (...first: string[]): string[] | undefined =>
    run
      .gitRaw(mainCheckout, ["rev-list", ...first, "--parents", "-n", "2000", run.TRUNK, "--"])
      .split("\n")
      .map((l) => l.split(" "))
      .find((p) => p.length > 2 && p.slice(2).includes(full));
  const line = mergeOf("--first-parent") ?? mergeOf();
  if (!line) return named;
  const log = run.gitRaw(mainCheckout, ["log", "--format=%h%x09%s", line[0] ?? "", `^${line[1]}`, "--"]);
  for (const row of log.split("\n").filter(Boolean)) {
    const [sha = "", ...subject] = row.split("\t");
    for (const id of fmt.subjectIds(run.form, subject.join("\t"))) if (!named.has(id)) named.set(id, sha);
  }
  return named;
}

/** Set every item's derived status from local refs; returns "B-n a → b" for each change. */
export function refreshStatuses(run: BacklogRun, b: Backlog, fetch = false): string[] {
  const status = containment(run, fetch);
  status.prime(b.items);
  const moved: string[] = [];
  for (const it of b.items) {
    const s = status(it);
    if (s === it.status) continue;
    moved.push(`${it.id} ${it.status} → ${s}`);
    it.status = s;
  }
  return moved;
}

// ---- the look-alikes and the inbox's filing --------------------------------

/** An item in the look-alike pool, with its status from git. */
type Pooled = Item & { archived?: boolean };

/** ITEMS and COPY's archived ones to compare a new line with, each with its status from git. */
export function similarPool(run: BacklogRun, items: Item[], copy: Copy): Pooled[] {
  const archived = copy.archived()?.items ?? [];
  const status = containment(run, false);
  status.prime([...items, ...archived]);
  return [
    ...items.map((i) => ({ ...i, status: status(i) })),
    ...archived.map((i) => ({ ...i, status: status(i), archived: true })),
  ];
}

/** The note naming a filed line's look-alikes. */
export const looksLikeNote = (similar: ReturnType<typeof inboxFmt.similarItems>): string =>
  `Looks like: ${similar.map((m) => `${m.id} (${m.status}${m.archived ? ", archived" : ""}) ${m.title}`).join("; ")}`;

/**
 * File every new inbox bullet as a tracker item (status inbox) and tag it with
 * its id. A line is always filed; one with look-alikes gets a note naming them.
 * With `storeText` (the project's inbox store file) its lines are filed instead,
 * untagged: each item's inbox note ends with the line's key, and a line whose key
 * an item (or an archived one, COPY's) already holds is not filed again.
 */
export function ingest(
  run: BacklogRun,
  b: Backlog,
  inbox: { text: string | null },
  copy: Copy,
  storeText?: string | null,
): { item: Item; similar: ReturnType<typeof inboxFmt.similarItems> }[] {
  const filed: { item: Item; similar: ReturnType<typeof inboxFmt.similarItems> }[] = [];
  const fromStore = storeText !== undefined;
  const text = fromStore ? storeText : inbox.text;
  if (text === null) return filed;
  const ctx = { by: run.who(), date: run.today() };
  const pool = similarPool(run, b.items, copy);
  const known = fromStore ? inboxFmt.inboxKeys([...b.items, ...(copy.archived()?.items ?? [])]) : null;
  // In file order. Tagging only appends to a line, so line numbers never shift.
  for (const e of inboxFmt.newInboxEntries(run.form, text)) {
    const key = known ? inboxFmt.lineKey(e) : null;
    if (key && known?.has(key)) continue;
    const title = inboxFmt.titleFromBullet(e.text);
    const asked = [title !== e.text.replace(/\s+/g, " ").trim() ? e.text : "", e.details]
      .filter(Boolean)
      .join("\n");
    const similar = inboxFmt.similarItems(run.form, e.text, pool);
    const it = fmt.add(run.form, b, { type: e.type, title, status: "inbox", ...ctx });
    const from = asked ? `From the inbox: ${asked.replace(/\n/g, " / ")}` : key ? "From the inbox" : "";
    if (from) fmt.addNote(it, { text: key ? `${from} ${inboxFmt.keyNote(key)}` : from, ...ctx });
    if (similar.length) fmt.addNote(it, { text: looksLikeNote(similar), ...ctx });
    if (key) known?.set(key, it.id);
    else inbox.text = inboxFmt.tagInboxLine(inbox.text as string, e.line, it.id);
    pool.push({ ...it });
    filed.push({ item: it, similar });
  }
  return filed;
}

// ---- the registry's archived rows and the doctor's shared findings --------

/** The PRD rows of COPY's archive (none without an archive or its table). */
export const archivedRows = (run: BacklogRun, copy: Copy) => {
  const a = copy.archived();
  return a ? checks.archivedRowsOf(run.form, a.preamble) : [];
};

/** Store lines filed (their key in an item's note of COPY) but still in the store: the doctor's. */
export function storeFindings(run: BacklogRun, copy: Copy): Finding[] {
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
export function strandedFindings(run: BacklogRun): Finding[] {
  const { mainCheckout, REMOTE, TRUNK } = run;
  const configRel = relative(mainCheckout, run.configFile);
  if (configRel.startsWith("..") || isAbsolute(configRel)) return [];
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  run.tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK);
  const text = showAt(run, tracking, configRel);
  if (text === null) return [];
  try {
    if (JSON.parse(text).inbox?.planning !== true) return [];
  } catch {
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
