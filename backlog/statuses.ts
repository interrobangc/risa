// The statuses that follow from git: an item with a commit is landed, on staging or live by which
// branches hold it. And the items a landed branch's commits name.
import * as fmt from "./items.ts";
import type { BacklogRun } from "./run.ts";

type Item = import("./items.ts").Item;
type Backlog = import("./items.ts").Backlog;
type Branch = "dev" | "staging" | "main";

/** An item's status from git, and the batch lookup to make first. */
export interface Status {
  (it: Item): string;
  prime: (items: Item[]) => void;
}

/** The remote's staging and main as last fetched, each ref's sha. */
function remoteCopies({ tryGit, mainCheckout, REMOTE }: BacklogRun): Map<string, string> {
  const refs = [`refs/remotes/${REMOTE}/staging`, `refs/remotes/${REMOTE}/main`];
  const out = tryGit(mainCheckout, "for-each-ref", "--format=%(refname) %(objectname)", ...refs) ?? "";
  return new Map(out.split("\n").map((l) => [l.split(" ")[0] ?? "", l.split(" ")[1] ?? ""]));
}

/**
 * A function from an item to its status, worked out from which branches
 * contain its commit (`fetch` updates the remote copies first). Batched: one
 * `rev-list` per branch and one lookup for every commit, so a write stays fast.
 */
export function containment(run: BacklogRun, fetch: boolean): Status {
  const { REMOTE, TRUNK, mainCheckout } = run;
  if (fetch) run.tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK, "staging", "main");
  // The remote copies there are, in one read per run, made only when an item's commit is
  // looked up (RISA-3645); after a fetch, read again.
  const remotes = (again = false) => run.once("remote copies", () => remoteCopies(run), { again });
  if (fetch) remotes(true);
  const ref = (b: string): string => (remotes().has(`refs/remotes/${REMOTE}/${b}`) ? `${REMOTE}/${b}` : b);
  const refs: Record<string, string> = {};
  const refOf = (b: Branch): string => (refs[b] ??= b === "dev" ? TRUNK : ref(b));
  const reach: Record<string, Set<string> | undefined> = {};
  /** The commits of each list read, by its tip: rev-list prints that first. */
  const byTip = new Map<string, Set<string>>();
  const reachable = (r: string): Set<string> => {
    // A remote copy at a tip already listed (the trunk's, once pushed) holds the same commits.
    reach[r] ??= byTip.get(remotes().get(`refs/remotes/${r}`) ?? "");
    if (!reach[r]) {
      let out = "";
      try {
        out = run.gitRaw(mainCheckout, ["rev-list", r, "--"]);
      } catch {
        // fallback: no such branch here: it contains nothing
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
