// `risa backlog ingest` and `similar` (RISA-3903): the new inbox lines filed as items, and
// the store inbox's filed lines removed once their items are on origin's trunk. Every
// function takes the run (backlog-context.ts) first.
import * as amend from "../storage/amend.ts";
import * as fmt from "../items.ts";
import * as inboxFmt from "./inbox-format.ts";
import type { Form } from "../form.ts";
import * as edits from "./inbox-edit.ts";
import { pushBacklogAhead } from "./origin.ts";
import { toolCmd } from "../../loops/config/config.ts";
import { pickup } from "./backlog-inbox.ts";
import { checkFrozen, current, onHubNow, projectStore } from "../storage/homes.ts";
import { showAt, withLock } from "../storage/trunk-home.ts";
import { ingest, similarPool } from "../backlog-shared.ts";
import { write } from "../storage/write.ts";
import { noteWait } from "../wait-note.ts";
import type { BacklogRun } from "../backlog-context.ts";

type Item = import("../items.ts").Item;
type Filed = ReturnType<typeof ingest>;

/**
 * After a store ingest's backlog commit: push trunk's backlog-only commits (the trunk
 * writer's rule), then remove from the store file, in one store write, every line
 * whose key origin's trunk's backlog (or archive) holds. A line whose item isn't on
 * origin stays for the next ingest; an origin or store it can't reach leaves them all.
 * Returns the lines to print.
 */
export function settleStore(run: BacklogRun): string[] {
  const { REMOTE, TRUNK, mainCheckout, tryGit } = run;
  const st = run.STORE as { repo: string; file: string };
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  const leave = (why: string): string[] => [
    `${why}: the filed lines stay in the inbox store for the next ingest`,
  ];
  if (tryGit(mainCheckout, "remote", "get-url", REMOTE) === null) return leave(`no ${REMOTE} remote`);
  if (tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK) === null)
    return leave(`couldn't fetch ${REMOTE}/${TRUNK}`);
  if (!tryGit(mainCheckout, "rev-parse", "--verify", "--quiet", tracking))
    return leave(`${REMOTE} has no ${TRUNK}`);
  const pushed = pushBacklogAhead({
    main: mainCheckout,
    remote: REMOTE,
    trunk: TRUNK,
    backlogFiles: run.BACKLOG_FILES,
    withLock: <T>(fn: () => T): T => withLock(run, fn),
  });
  if (pushed === "refused") console.error(`${REMOTE}/${TRUNK} refused the push of the backlog commits`);
  const onOrigin = [run.REL, run.ARCHIVE_REL].flatMap((rel) => {
    const t = showAt(run, tracking, rel);
    return t === null ? [] : fmt.parse(run.form, t, { lenient: true }).items;
  });
  let gone = 0;
  let sha: string | null | undefined;
  try {
    sha = projectStore(run).write(
      st.file,
      (t: string | null) => {
        const dropped = dropFiled(run.form, t, onOrigin);
        gone = dropped.gone;
        return dropped.text;
      },
      `inbox: remove the lines filed on ${REMOTE}/${TRUNK}\n\nBy: ${run.who()}\n`,
    );
  } catch (e) {
    if (e instanceof Error && e.name === "StoreError") return leave(e.message);
    throw e;
  }
  if (!sha) return [];
  return [
    `removed ${gone} filed line${gone === 1 ? "" : "s"} from ${st.repo} ${st.file} as ${sha.slice(0, 7)}`,
  ];
}

/**
 * TEXT (a store inbox file) without its lines whose key one of ITEMS holds, and how many
 * went; null stays null.
 */
export function dropFiled(
  form: Form,
  text: string | null,
  items: Item[],
): { text: string | null; gone: number } {
  if (text === null) return { text, gone: 0 };
  const keys = inboxFmt.inboxKeys(items);
  const drop = inboxFmt.newInboxEntries(form, text).filter((e) => keys.has(inboxFmt.lineKey(e)));
  // Bottom up: a removal never moves the lines above it.
  return { text: drop.reduceRight((acc, e) => edits.removeEntry(acc, e.line), text), gone: drop.length };
}

/** An ingest's printed report. */
function sayFiled(filed: Filed): void {
  for (const { item: it, similar } of filed) {
    console.log(`${it.id}  ${it.type.padEnd(8)}  ${it.title}`);
    for (const m of similar) console.log(`  looks like ${inboxFmt.similarLine(m)}`);
  }
  console.log(filed.length ? `filed ${filed.length}` : "nothing new in the inbox");
}

/**
 * `ingest` with inbox.planning: the store inbox's new lines filed and every filed line
 * dropped from it, in the backlog's one store commit (no pickup, trunk fetch or push).
 */
function ingestToStore(run: BacklogRun): void {
  const filed = write(
    run,
    "ingest",
    (items: Filed) => {
      const list = items.map((f) => f.item.id);
      return {
        ids: list,
        text: list.length ? `file ${amend.idList(list)} from the inbox` : "drop filed inbox lines",
      };
    },
    (b, c) => {
      const st = c.storeInbox as { text: string | null };
      const out = ingest(run, b, c.inbox, c.copy, st.text);
      st.text = dropFiled(run.form, st.text, [...b.items, ...(c.copy.archived()?.items ?? [])]).text;
      return out;
    },
    { storeInbox: true },
  );
  sayFiled(filed);
}

/**
 * `ingest`: with inbox.planning the store's one commit, else the trunk's (and the store's
 * lines). A step that waits past 10 s is named on stderr (wait-note.ts).
 */
export function ingestCommand(run: BacklogRun): void {
  const { STORE } = run;
  if (run.PLANNING) {
    noteWait("the backlog's write (the hub and the inbox store)", () => ingestToStore(run));
    // Its write fetched the store's inbox file.
    if (onHubNow(run)) checkFrozen(run);
    return;
  }
  // Before the lock: dev-sync takes it too.
  noteWait(`dev-sync (a fetch of ${run.REMOTE}, then the backlog lock)`, () =>
    pickup(run, `${toolCmd.backlog} ingest`),
  );
  // A store's file is read before the lock (a fetch); its lines are filed under it.
  const storeText = STORE
    ? noteWait("a fetch of the inbox store", () => projectStore(run).read(STORE.file))
    : undefined;
  const filed = write(
    run,
    "ingest",
    (items: Filed) => {
      const list = items.map((f) => f.item.id);
      return { ids: list, text: `file ${amend.idList(list)} from the inbox` };
    },
    (b, c) => ingest(run, b, c.inbox, c.copy, storeText),
    { storeRead: !!STORE }, // the guard reads that fetch's copy
  );
  sayFiled(filed);
  if (!STORE) return;
  const settled = noteWait(`${run.REMOTE} and the inbox store (a fetch and the pushes)`, () =>
    settleStore(run),
  );
  for (const line of settled) console.log(line);
}

/**
 * `similar <text…> [--json]`: the items that look like TEXT (read only). --json: each with its
 * score, its commit and `exact` (inbox-format.ts similarItems).
 */
export function similarCommand(run: BacklogRun, pos: string[], opts: { json?: unknown } = {}): void {
  const text = pos.join(" ");
  if (!text.trim()) throw new fmt.BacklogError("usage: similar <text…> [--json]");
  const copy = current(run);
  const pool = similarPool(run, copy.backlog({ lenient: true }).items, copy);
  const matches = inboxFmt.similarItems(run.form, text, pool);
  if (opts.json) {
    const commits = new Map(pool.map((i) => [i.id, i.commit]));
    return console.log(JSON.stringify(matches.map((m) => ({ ...m, commit: commits.get(m.id) ?? "" }))));
  }
  for (const m of matches) console.log(inboxFmt.similarLine(m));
  if (!matches.length) console.log("no look-alikes");
}
