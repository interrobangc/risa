// `risa backlog inbox` on the trunk inbox or the store's (RISA-3903): add, move, edit,
// remove and the list, written through the origin writer (origin.ts), and the pickup
// (`dev-sync`) after a push. Every function takes the run (backlog-context.ts) first.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as fmt from "../items.ts";
import * as inboxFmt from "./inbox-format.ts";
import * as edits from "./inbox-edit.ts";
import { LookAlikeStop } from "./inbox-edit.ts";
import { mergeInbox } from "./inbox-merge.ts";
import { pushInboxEdit } from "./origin.ts";
import { toolCmd } from "../../loops/config/config.ts";
import { GIT_TIMEOUT_MS, readText } from "../backlog-context.ts";
import { current } from "../storage/homes.ts";
import { showAt, withLock } from "../storage/trunk-home.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { storeInbox } from "./inbox-commands.ts";
import { similarPool } from "../backlog-shared.ts";
import type { BacklogRun } from "../backlog-context.ts";

type InboxEntry = import("./inbox-format.ts").InboxEntry;
type Opts = Record<string, string | true | undefined>;

/**
 * The main checkout of the repo DIR is in (its first worktree), or null outside one. A folder
 * in the run's main checkout with no `.git` between them (no nested repo or worktree) is in
 * its repo: the run's main checkout, with no second `git worktree list` (RISA-3996).
 */
const mainOf = (run: BacklogRun, dir: string): string | null => {
  if (inMain(run.mainCheckout, dir)) return run.mainCheckout;
  return (
    run
      .tryGit(dir, "worktree", "list", "--porcelain")
      ?.split("\n")[0]
      ?.replace(/^worktree /, "") || null
  );
};

/** Whether DIR is MAIN or a folder in it with no `.git` file or folder on the way down. */
const inMain = (main: string, dir: string): boolean => {
  let rel: string;
  try {
    rel = relative(realpathSync(main), realpathSync(dir));
  } catch {
    // fallback: a missing folder is left to `git worktree list`, which says where it is, if anywhere.
    return false;
  }
  if (rel.startsWith("..") || rel.startsWith(sep)) return false;
  const parts = rel ? rel.split(sep) : [];
  let at = main;
  for (const part of parts) {
    at = join(at, part);
    if (existsSync(join(at, ".git"))) return false;
  }
  return true;
};

/** Whether two paths name one folder (both real paths), false when either is missing. */
const sameDir = (a: string, b: string): boolean => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * The pickup: `dev-sync` (loops/shared/lib.sh), best effort. Its
 * output goes to stderr; a refusal (the checkout off dev, mid-merge, other
 * edits in the way) prints why it skipped, and the command carries on. lib.sh
 * may live anywhere (a release install, `~/.risa/releases/<tag>/`, is a worktree
 * of Risa's own repo): it runs on this command's project, the main checkout the
 * current directory is in, and only when the project's config (the file this
 * command loaded, RISA_CONFIG's) is in that checkout and RISA_MAIN, when set,
 * names it, so a run against another repository never moves this one's dev.
 * lib.sh finds its repo from that checkout (find_repo, as `risa` does) and reads
 * that config.
 */
export function pickup(run: BacklogRun, why: string, pushed?: string): void {
  const { REMOTE, TRUNK, mainCheckout, configFile } = run;
  if (process.env.BACKLOG_PICKUP === "off") return;
  const lib = fileURLToPath(new URL("../../loops/shared/lib.sh", import.meta.url));
  const skip = (reason: string): void => console.error(`pickup skipped: ${reason}`);
  if (!existsSync(lib)) return skip(`no ${lib}`);
  const configMain = mainOf(run, dirname(configFile));
  if (!configMain || !sameDir(configMain, mainCheckout))
    return skip(`the config ${configFile} belongs to another checkout than ${mainCheckout}`);
  const pinned = process.env.RISA_MAIN;
  if (pinned && !sameDir(mainOf(run, pinned) ?? pinned, mainCheckout))
    return skip(`RISA_MAIN (${pinned}) names another checkout than ${mainCheckout}`);
  if (REMOTE !== "origin") return skip(`dev-sync works with origin, not ${REMOTE}`);
  if (run.tryGit(mainCheckout, "remote", "get-url", REMOTE) === null) return skip(`no ${REMOTE} remote`);
  const script = [
    'source "$0" || exit 1',
    'find_repo "$1" && [[ $main -ef $1 ]] || die "dev-sync: lib.sh found $main, not $1"',
    'dev_sync "$2"',
  ].join("\n");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TRUNK,
    RISA_CONFIG: configFile,
    RISA_MAIN: mainCheckout,
  };
  delete env.RISA_CONFIG_FOUND; // a pin: lib.sh's find_repo keeps it
  // Just fetched and pushed: dev-sync takes the pushed commit as origin/dev, no second fetch (RISA-3996).
  if (pushed) env.DEV_SYNC_THERE = pushed;
  else delete env.DEV_SYNC_THERE;
  const r = spawnSync("bash", ["-c", script, lib, mainCheckout, why], {
    cwd: mainCheckout,
    encoding: "utf8",
    env,
    timeout: GIT_TIMEOUT_MS,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status === 0) {
    if (out) console.error(out);
    return;
  }
  skip(out.split("\n").at(-1) || `dev-sync exited ${r.status ?? r.signal}`);
}

/**
 * The inbox as it stands: origin/dev's copy merged with the working copy (on
 * their merge base), or the working copy alone with no origin/dev.
 * `fetch`: fetch first, best effort. `at`: origin/dev's tip and its copy, already read.
 */
function mergedInbox(
  run: BacklogRun,
  fetch: boolean,
  at?: { tip: string; text: string | null },
): string | null {
  const { REMOTE, TRUNK, INBOX_REL, mainCheckout, tryGit } = run;
  const working = readText(run.inboxFile);
  const tracking = `refs/remotes/${REMOTE}/${TRUNK}`;
  if (fetch && tryGit(mainCheckout, "remote", "get-url", REMOTE) !== null)
    if (tryGit(mainCheckout, "fetch", "--quiet", REMOTE, TRUNK) === null)
      console.error(`couldn't fetch ${REMOTE}/${TRUNK}: its last fetched copy is used`);
  const theirs = at ? at.text : showAt(run, tracking, INBOX_REL);
  if (theirs === null) return working;
  if (working === null) return theirs;
  const base = tryGit(mainCheckout, "merge-base", `refs/heads/${TRUNK}`, at?.tip ?? tracking);
  const baseText = base && (base === at?.tip ? theirs : showAt(run, base, INBOX_REL));
  return mergeInbox(run.form, baseText ?? "", working, theirs).text;
}

/** The writer's fixed parts, for one inbox command. */
const originWrite = (run: BacklogRun) => ({
  main: run.mainCheckout,
  gitDir: run.gitDir,
  remote: run.REMOTE,
  trunk: run.TRUNK,
  rel: run.INBOX_REL,
  name: run.NAME,
  backlogFiles: run.BACKLOG_FILES,
  withLock: <T>(fn: () => T): T => withLock(run, fn),
});

const sayPushed = (run: BacklogRun, commit: string): string =>
  `on ${run.REMOTE}/${run.TRUNK} as ${commit.slice(0, 7)}`;

/** The items a new line is compared with, archived ones too. */
const openPool = (run: BacklogRun) => {
  const copy = current(run);
  return similarPool(run, copy.backlog({ lenient: true }).items, copy);
};

/** `inbox add <type> <text…> [--details TEXT] [--anyway]`. */
function inboxAdd(run: BacklogRun, args: string[], opts: Opts): void {
  const [type, ...words] = args;
  const text = words.join(" ");
  if (!type || !text.trim()) throw new fmt.BacklogError("usage: inbox add <type> <text…> [--details TEXT]");
  fmt.checkType(type);
  const details = typeof opts.details === "string" ? opts.details : "";
  edits.addEntry(run.form, "", type, text, details); // a bad line fails here, before any network
  const { commit, text: pushed } = pushInboxEdit({
    ...originWrite(run),
    message: {
      tool: "inbox add",
      ids: [],
      text: `inbox: add (${type}) ${inboxFmt.titleFromBullet(text)}`,
      lines: [`By: ${run.who()}`],
    },
    precheck: (tip, tipText) => {
      if (opts.anyway) return;
      const merged = mergedInbox(run, false, { tip, text: tipText });
      const lines = merged === null ? [] : inboxFmt.newInboxEntries(run.form, merged);
      const pool = [
        ...openPool(run),
        ...lines.map((e) => ({ id: "inbox", status: "unfiled", prd: "", title: e.text })),
      ];
      const matches = inboxFmt.similarItems(run.form, text, pool);
      if (matches.length) throw new LookAlikeStop(matches);
    },
    edit: (t: string) => edits.addEntry(run.form, t, type, text, details),
  });
  if (!commit) return console.log("nothing changed");
  const heading = edits.headingFor(pushed ?? "", type);
  console.log(`added under ${heading} ${sayPushed(run, commit)}: ${inboxFmt.titleFromBullet(text)}`);
  pickup(run, "an inbox push", commit);
}

/**
 * The one unfiled bullet `words` find in `t` (origin/dev's inbox), for move,
 * edit and remove. A filed one (tagged on origin/dev, or only on local dev's
 * copy, `localText`) throws `filed(entry, id)`; none, or several, throw why.
 */
function findUnfiled(
  run: BacklogRun,
  t: string,
  localText: string | null,
  words: string,
  filed: (e: InboxEntry, id: string) => Error,
): InboxEntry {
  const key = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
  const local = localText === null ? [] : inboxFmt.parseInbox(run.form, localText);
  const hits = edits.findEntries(run.form, t, words);
  if (!hits.length) {
    const there = localText === null ? [] : edits.findEntries(run.form, localText, words).filter((e) => e.id);
    const [only] = there;
    if (there.length === 1 && only) throw filed(only, only.id as string);
    const work = readText(run.inboxFile);
    if (work !== null && edits.findEntries(run.form, work, words).length)
      throw new fmt.BacklogError(
        `"${words}" is only in your uncommitted ${run.INBOX_REL}, not on ${run.REMOTE}/${run.TRUNK}: change it there by hand`,
      );
    throw new fmt.BacklogError(`no inbox line on ${run.REMOTE}/${run.TRUNK} has "${words}"`);
  }
  if (hits.length > 1)
    throw new fmt.BacklogError(
      `"${words}" is in ${hits.length} inbox lines (${hits.map((e) => `"${inboxFmt.titleFromBullet(e.text)}"`).join(", ")}): give more of its words`,
    );
  const e = hits[0] as InboxEntry;
  if (e.id) throw filed(e, e.id);
  const tagged = local.find((l) => l.id && key(l.text) === key(e.text));
  if (tagged) throw filed(e, tagged.id as string);
  return e;
}

/** A filed line's refusal: `then` says what to do instead. */
const filedAs = (e: { text: string }, id: string, then: string): Error =>
  new fmt.BacklogError(`"${inboxFmt.titleFromBullet(e.text)}" is filed as ${id}: ${then}`);

/** `inbox move <words…> <type>`. */
function inboxMove(run: BacklogRun, args: string[]): void {
  const type = args.at(-1);
  const words = args.slice(0, -1).join(" ");
  if (!type || !words.trim()) throw new fmt.BacklogError("usage: inbox move <words…> <type>");
  fmt.checkType(type);
  let moved: { text: string; from: string } | null = null;
  const { commit, text: pushed } = pushInboxEdit({
    ...originWrite(run),
    message: {
      tool: "inbox move",
      ids: [],
      text: `inbox: move "${inboxFmt.titleFromBullet(words)}" to ${type}`,
      lines: [`By: ${run.who()}`],
    },
    edit: (t: string, localText: string | null) => {
      moved = null;
      const e = findUnfiled(run, t, localText, words, (x, id) =>
        filedAs(x, id, `change the item instead: ${toolCmd.backlog} set ${id} type=${type}`),
      );
      if (e.type === type) return t;
      moved = { text: e.text, from: e.type };
      return edits.moveEntry(t, e.line, type);
    },
  });
  const done = moved as { text: string; from: string } | null;
  if (!commit || !done) return console.log(`already under ${type}: nothing to move`);
  const heading = edits.headingFor(pushed ?? "", type);
  console.log(`moved to ${heading} ${sayPushed(run, commit)}: ${inboxFmt.titleFromBullet(done.text)}`);
  pickup(run, "an inbox push", commit);
}

/** `inbox edit <words…> --to TEXT [--details TEXT]`: reword an unfiled bullet in place. */
function inboxEdit(run: BacklogRun, args: string[], opts: Opts): void {
  const words = args.join(" ");
  const to = typeof opts.to === "string" ? opts.to : undefined;
  const details = typeof opts.details === "string" ? opts.details : undefined;
  if (!words.trim() || (to === undefined && details === undefined))
    throw new fmt.BacklogError("usage: inbox edit <words…> --to TEXT [--details TEXT]");
  if (to !== undefined) edits.addEntry(run.form, "", "bug", to); // a bad line fails here, before any network
  let changed: { was: string; now: string } | null = null;
  const { commit } = pushInboxEdit({
    ...originWrite(run),
    message: {
      tool: "inbox edit",
      ids: [],
      text: `inbox: edit "${inboxFmt.titleFromBullet(words)}"`,
      lines: [`By: ${run.who()}`],
    },
    edit: (t: string, localText: string | null) => {
      changed = null;
      const e = findUnfiled(run, t, localText, words, (x, id) =>
        filedAs(x, id, "change the item instead, in the backlog session"),
      );
      const out = edits.rewordEntry(run.form, t, e.line, to ?? e.text, details);
      if (out !== t)
        changed = { was: e.text, now: to === undefined ? e.text : to.replace(/\s+/g, " ").trim() };
      return out;
    },
  });
  const done = changed as { was: string; now: string } | null;
  if (!commit || !done) return console.log("the line already says that: nothing to change");
  const { was, now } = done;
  console.log(
    `edited ${sayPushed(run, commit)}: ${was === now ? inboxFmt.titleFromBullet(now) : `"${inboxFmt.titleFromBullet(was)}" is now "${inboxFmt.titleFromBullet(now)}"`}`,
  );
  pickup(run, "an inbox push", commit);
}

/** `inbox remove <words…>`: an unfiled bullet and its details. */
function inboxRemove(run: BacklogRun, args: string[]): void {
  const words = args.join(" ");
  if (!words.trim()) throw new fmt.BacklogError("usage: inbox remove <words…>");
  let removed: string | null = null;
  const { commit } = pushInboxEdit({
    ...originWrite(run),
    message: {
      tool: "inbox remove",
      ids: [],
      text: `inbox: remove "${inboxFmt.titleFromBullet(words)}"`,
      lines: [`By: ${run.who()}`],
    },
    edit: (t: string, localText: string | null) => {
      const e = findUnfiled(run, t, localText, words, (x, id) =>
        filedAs(x, id, "drop the item instead, in the backlog session"),
      );
      removed = e.text;
      return edits.removeEntry(t, e.line);
    },
  });
  const gone = removed as string | null;
  if (!commit || gone === null) return console.log("nothing changed");
  console.log(`removed ${sayPushed(run, commit)}: ${inboxFmt.titleFromBullet(gone)}`);
  pickup(run, "an inbox push", commit);
}

/** `inbox [add|move|edit|remove] …` (but `to-repo`: backlog-moves.ts). */
export function inboxCommand(run: BacklogRun, sub: string | undefined, args: string[], opts: Opts): void {
  const { STORE } = run;
  if (STORE) {
    const at = {
      form: run.form,
      store: storeFor(STORE.repo),
      file: STORE.file,
      by: run.who(),
      pool: () => openPool(run),
    };
    for (const line of storeInbox(at, sub, args, opts)) console.log(line);
    return;
  }
  if (sub === "add") return inboxAdd(run, args, opts);
  if (sub === "move") return inboxMove(run, args);
  if (sub === "edit") return inboxEdit(run, args, opts);
  if (sub === "remove") return inboxRemove(run, args);
  if (sub !== undefined)
    throw new fmt.BacklogError(`unknown inbox command "${sub}" (add, move, edit, remove)`);
  const merged = mergedInbox(run, true);
  const pending = merged === null ? [] : inboxFmt.newInboxEntries(run.form, merged);
  for (const e of pending) console.log(`${e.type.padEnd(8)}  ${e.text}`);
  console.log(
    pending.length
      ? `${pending.length} not filed yet (${toolCmd.backlog} ingest)`
      : "nothing new in the inbox",
  );
}
