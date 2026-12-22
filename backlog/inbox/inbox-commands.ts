// The inbox commands on an inbox store's file (loops/store/private-store-write.ts): `add`, `move`,
// `edit`, `remove` and the list, as `backlog inbox …` runs them for a project with an
// `inbox` group and as the store CLI runs them with `--project`. Same arguments, same
// refusals and the same look-alike stop (exit 3 at the caller) as the trunk writer's;
// each write is one store commit, its line naming it: `on <repo> <file> as <sha>`.
// This runs no git: it asks the store it is given. A pool that finds a moved backlog's
// hub down (HubDown, HubOld, NoHub) is empty: the line is filed in git all the same, and
// HUB_DOWN_LINE is added to what the command prints.
import * as fmt from "../items.ts";
import * as inboxFmt from "./inbox-format.ts";
import type { Form } from "../form.ts";
import * as edits from "./inbox-edit.ts";
import { LookAlikeStop } from "./inbox-edit.ts";

type PoolItem = {
  id: string;
  status: string;
  prd: string;
  title: string;
  notes?: string;
  archived?: boolean;
};
/** The store, the project's file there, who writes, and the backlog's items
 * to compare a new line with (none when the backlog isn't on this machine). */
type StoreAt = {
  /** The ids' form. */
  form: Form;
  store: ReturnType<typeof import("../../loops/store/private-store-write.ts").storeFor>;
  file: string;
  by: string;
  pool: () => PoolItem[];
};
type Opts = Record<string, string | boolean | undefined>;

/** The bullets of `text` not filed yet, as pool items. */
const unfiledPool = (form: Form, text: string | null) =>
  text === null
    ? []
    : inboxFmt
        .newInboxEntries(form, text)
        .map((e) => ({ id: "inbox", status: "unfiled", prd: "", title: e.text }));

/**
 * One inbox command on the store's file; the lines to print. A refusal throws a
 * BacklogError, a look-alike a LookAlikeStop, a store that can't be written a StoreError.
 * @param sub add, move, edit, remove, or undefined for the list
 */
export function storeInbox(at: StoreAt, sub: string | undefined, args: string[], opts: Opts): string[] {
  const lines = storeInboxLines({ ...at, pool: () => poolOf(at) }, sub, args, opts);
  return downAt.has(at) ? [...lines, HUB_DOWN_LINE] : lines;
}

/** Said when the look-alike pool couldn't be read: the line is filed all the same. */
export const HUB_DOWN_LINE = "inbox: the hub is down; filed without the look-alike check";
/** The calls whose pool found the hub down, unreachable or not configured. */
const downAt = new WeakSet<StoreAt>();
/** AT's pool; a moved backlog's hub down, too old or not configured is an empty one. */
function poolOf(at: StoreAt) {
  try {
    return at.pool();
  } catch (e) {
    if (!["HubDown", "HubOld", "NoHub"].includes((e as Error | undefined)?.name ?? "")) throw e;
    downAt.add(at);
    return [];
  }
}

/** storeInbox's lines, AT's pool already guarded. */
function storeInboxLines(at: StoreAt, sub: string | undefined, args: string[], opts: Opts): string[] {
  const { store, file } = at;
  let keys: Map<string, string> | null = null;
  /** The item whose note holds the line's key (filed, not yet removed from the store), or undefined. */
  const filedBy = (e: inboxFmt.InboxEntry) =>
    (keys ??= inboxFmt.inboxKeys(at.pool().map((i) => ({ id: i.id, notes: i.notes ?? "" })))).get(
      inboxFmt.lineKey(e),
    );
  const where = (sha: string) => `on ${store.repo} ${file} as ${sha.slice(0, 7)}`;
  const write = (subject: string, edit: (t: string | null) => string | null) =>
    store.write(file, edit, `${subject}\n\nBy: ${at.by}\n`);
  /** The one unfiled bullet `words` find in `t`; a filed one (tagged, or its key in an item's note) throws `filed(entry, id)`. */
  const findUnfiled = (
    t: string | null,
    words: string,
    filed: (e: inboxFmt.InboxEntry, id: string) => Error,
  ) => {
    const hits = edits.findEntries(at.form, t ?? "", words);
    if (!hits.length) throw new fmt.BacklogError(`no inbox line in ${store.repo} ${file} has "${words}"`);
    if (hits.length > 1)
      throw new fmt.BacklogError(
        `"${words}" is in ${hits.length} inbox lines (${hits.map((e) => `"${inboxFmt.titleFromBullet(e.text)}"`).join(", ")}): give more of its words`,
      );
    const e = hits[0];
    if (e.id) throw filed(e, e.id);
    // Filed by a store ingest but still here (its removal waits on origin): its key is taken.
    const id = filedBy(e);
    if (id) throw filed(e, id);
    return e;
  };
  const filedAs = (e: { text: string }, id: string, then: string) =>
    new fmt.BacklogError(`"${inboxFmt.titleFromBullet(e.text)}" is filed as ${id}: ${then}`);

  switch (sub) {
    case undefined: {
      const entries = inboxFmt.newInboxEntries(at.form, store.read(file) ?? "");
      return [
        ...entries.map((e) => `${e.type.padEnd(8)}  ${e.text}`),
        entries.length
          ? `${entries.length} not filed yet (${at.form.tool.backlog} ingest)`
          : "nothing new in the inbox",
      ];
    }
    case "add": {
      const [type, ...words] = args;
      const text = words.join(" ");
      if (!type || !text.trim())
        throw new fmt.BacklogError("usage: inbox add <type> <text…> [--details TEXT]");
      fmt.checkType(type);
      const details = typeof opts.details === "string" ? opts.details : "";
      edits.addEntry(at.form, "", type, text, details); // a bad line fails here, before any network
      let items: PoolItem[] | null = null;
      let after = "";
      const sha = write(`inbox: add (${type}) ${inboxFmt.titleFromBullet(text)}`, (t) => {
        if (!opts.anyway) {
          items ??= at.pool();
          const matches = inboxFmt.similarItems(at.form, text, [...items, ...unfiledPool(at.form, t)]);
          if (matches.length) throw new LookAlikeStop(matches);
        }
        after = edits.addEntry(at.form, t ?? "# Inbox\n", type, text, details);
        return after;
      });
      if (!sha) return ["nothing changed"];
      return [
        `added under ${edits.headingFor(after, type)} ${where(sha)}: ${inboxFmt.titleFromBullet(text)}`,
      ];
    }
    case "move": {
      const type = args.at(-1);
      const words = args.slice(0, -1).join(" ");
      if (!type || !words.trim()) throw new fmt.BacklogError("usage: inbox move <words…> <type>");
      fmt.checkType(type);
      let moved: { text: string; after: string } | null = null;
      const sha = write(`inbox: move "${inboxFmt.titleFromBullet(words)}" to ${type}`, (t) => {
        moved = null;
        const e = findUnfiled(t, words, (x, id) =>
          filedAs(x, id, `change the item instead: ${at.form.tool.backlog} set ${id} type=${type}`),
        );
        if (e.type === type) return t;
        const after = edits.moveEntry(t as string, e.line, type);
        moved = { text: e.text, after };
        return after;
      });
      if (!sha || !moved) return [`already under ${type}: nothing to move`];
      const { text, after } = moved as { text: string; after: string };
      return [`moved to ${edits.headingFor(after, type)} ${where(sha)}: ${inboxFmt.titleFromBullet(text)}`];
    }
    case "edit": {
      const words = args.join(" ");
      const to = typeof opts.to === "string" ? opts.to : undefined;
      const details = typeof opts.details === "string" ? opts.details : undefined;
      if (!words.trim() || (to === undefined && details === undefined))
        throw new fmt.BacklogError("usage: inbox edit <words…> --to TEXT [--details TEXT]");
      if (to !== undefined) edits.addEntry(at.form, "", "bug", to); // a bad line fails here, before any network
      let changed: { was: string; now: string } | null = null;
      const sha = write(`inbox: edit "${inboxFmt.titleFromBullet(words)}"`, (t) => {
        changed = null;
        const e = findUnfiled(t, words, (x, id) =>
          filedAs(x, id, "change the item instead, in the backlog session"),
        );
        const out = edits.rewordEntry(at.form, t as string, e.line, to ?? e.text, details);
        if (out !== t)
          changed = { was: e.text, now: to === undefined ? e.text : to.replace(/\s+/g, " ").trim() };
        return out;
      });
      if (!sha || !changed) return ["the line already says that: nothing to change"];
      const { was, now } = changed as { was: string; now: string };
      return [
        `edited ${where(sha)}: ${was === now ? inboxFmt.titleFromBullet(now) : `"${inboxFmt.titleFromBullet(was)}" is now "${inboxFmt.titleFromBullet(now)}"`}`,
      ];
    }
    case "remove": {
      const words = args.join(" ");
      if (!words.trim()) throw new fmt.BacklogError("usage: inbox remove <words…>");
      let removed: string | null = null;
      const sha = write(`inbox: remove "${inboxFmt.titleFromBullet(words)}"`, (t) => {
        const e = findUnfiled(t, words, (x, id) =>
          filedAs(x, id, "drop the item instead, in the backlog session"),
        );
        removed = e.text;
        return edits.removeEntry(t as string, e.line);
      });
      if (!sha || removed === null) return ["nothing changed"];
      return [`removed ${where(sha)}: ${inboxFmt.titleFromBullet(removed)}`];
    }
    default:
      throw new fmt.BacklogError(`unknown inbox command "${sub}" (add, move, edit, remove)`);
  }
}
