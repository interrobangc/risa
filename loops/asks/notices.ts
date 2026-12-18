// The notice board's store: one-way, advisory lines sessions post for each
// other ("landed X: sync at your next wave boundary"), one JSON file per notice
// in a directory (`.loops/.notices/<id>.json` in the main checkout; machine
// local, untracked). `asks/notice.ts` is its command line (`notice`,
// `notices`); this module only reads and writes the files it is handed.
//
// A notice: { id, session, topic, text, postedAt, expiresAt }. Ids are n1, n2,
// …: a create takes the next free one exclusively (link(2) of a fully written
// temp file, so a reader never sees half a file and two creates never share an
// id), retrying the next id when another create won. `.seq` keeps the highest
// id handed out, so an id isn't reused after its notice expires and its file
// is pruned (a late `--done` can't withdraw someone else's newer notice).
// Every write and every list deletes the expired files first. `.seen/` keeps,
// per session, the ids a gated command has already shown it (sessionGateLines).
// Withdrawing a
// notice deletes its file. Nothing blocks on a notice: the claim and the leases
// do the blocking.
import { toolCmd } from "../config/config.ts";
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { age } from "./asks.ts";

/** The default life, in minutes, and the longest a notice may live. */
export const DEFAULT_MINUTES = 60;
export const MAX_MINUTES = 24 * 60;
/** The longest line a notice may carry. */
export const MAX_TEXT = 400;

const ID_FILE = /^n(\d+)\.json$/;
/** The high-water marks (one empty file per number); `.seq`, a file holding one number, is the old form, read only. */
const SEQ_DIR = ".seq.d";
const LEGACY_SEQ = ".seq";

export class NoticeError extends Error {}

/** A stored notice: one JSON file. */
export type Notice = {
  id: string;
  session: string | null;
  topic: string | null;
  text: string;
  postedAt: string;
  expiresAt: string;
};

const errCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

const tmpName = (dir: string): string =>
  join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
const gone = (file: string): void => {
  try {
    unlinkSync(file);
  } catch (e) {
    if (errCode(e) !== "ENOENT") throw e;
  }
};

/** The numbers of the ids in DIR (none when DIR is missing). */
const idNumbers = (dir: string): number[] => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (errCode(e) === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });
};

const readLegacySeq = (dir: string): number => {
  try {
    return Number(readFileSync(join(dir, LEGACY_SEQ), "utf8").trim()) || 0;
  } catch {
    return 0;
  }
};

const seqMarks = (dir: string): number[] => {
  try {
    return readdirSync(join(dir, SEQ_DIR)).flatMap((n: string) => (/^\d+$/.test(n) ? [Number(n)] : []));
  } catch (e) {
    if (errCode(e) === "ENOENT") return [];
    throw e;
  }
};

/** The highest id number ever handed out in DIR (0 for none). */
export const readSeq = (dir: string): number => Math.max(0, readLegacySeq(dir), ...seqMarks(dir));

/**
 * Raise the high-water mark to at least N; never lowers it, whatever other
 * raises run alongside (each deletes only marks below its own, so the highest
 * mark survives).
 */
export function raiseSeq(dir: string, n: number): void {
  const marks = join(dir, SEQ_DIR);
  mkdirSync(marks, { recursive: true });
  writeFileSync(join(marks, String(n)), "");
  for (const m of seqMarks(dir)) if (m < n) gone(join(marks, String(m)));
  const legacy = readLegacySeq(dir);
  if (legacy && legacy <= n) gone(join(dir, LEGACY_SEQ));
}

const read = (dir: string, n: number): Notice | null => {
  try {
    return JSON.parse(readFileSync(join(dir, `n${n}.json`), "utf8"));
  } catch (e) {
    if (errCode(e) === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
};

const expired = (notice: Notice, now: number): boolean => !(Date.parse(notice.expiresAt) > now);

/** Delete the expired notices' files; returns the live ones, oldest first. */
function prune(dir: string, now: number = Date.now()): Notice[] {
  const live: Notice[] = [];
  for (const n of idNumbers(dir).sort((a, b) => a - b)) {
    const notice = read(dir, n);
    if (!notice) continue;
    if (expired(notice, now)) gone(join(dir, `n${n}.json`));
    else live.push(notice);
  }
  return live.sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt) || idOf(a) - idOf(b));
}
const idOf = (notice: Notice): number => Number(String(notice.id).slice(1));

/** The line as stored: whitespace folded into one line. */
export const oneLine = (text: unknown): string =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** Post a notice; returns the stored notice. */
export function createNotice(
  dir: string,
  {
    text,
    session = null,
    topic = null,
    minutes = DEFAULT_MINUTES,
    now,
  }: { text: string; session?: string | null; topic?: string | null; minutes?: number; now?: number },
): Notice {
  const line = oneLine(text);
  if (!line) throw new NoticeError("a notice needs its text");
  if (line.length > MAX_TEXT)
    throw new NoticeError(
      `a notice is one line of at most ${MAX_TEXT} characters (this one has ${line.length})`,
    );
  const mins = Number(minutes);
  if (!(mins > 0)) throw new NoticeError("--for takes a number of minutes above 0");
  if (mins > MAX_MINUTES)
    throw new NoticeError(
      `a notice lives at most ${MAX_MINUTES} minutes (24 hours); --for ${minutes} is longer`,
    );
  const at = now ?? Date.now();
  mkdirSync(dir, { recursive: true });
  prune(dir, at);
  const base = {
    session: session || null,
    topic: topic || null,
    text: line,
    postedAt: new Date(at).toISOString(),
    expiresAt: new Date(at + mins * 60_000).toISOString(),
  };
  let n = Math.max(readSeq(dir), ...idNumbers(dir)) + 1;
  for (;;) {
    const id = `n${n}`;
    const record: Notice = { id, ...base };
    const tmp = tmpName(dir);
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
    try {
      linkSync(tmp, join(dir, `${id}.json`));
    } catch (e) {
      if (errCode(e) !== "EEXIST") throw e;
      n++;
      continue;
    } finally {
      gone(tmp);
    }
    raiseSeq(dir, n);
    return record;
  }
}

/** The live notices, oldest first; deletes the expired ones' files. */
export function listNotices(dir: string, { now }: { now?: number } = {}): Notice[] {
  return prune(dir, now ?? Date.now());
}

/** Withdraw a live notice (delete its file); returns it. */
export function withdrawNotice(dir: string, id: string, { now }: { now?: number } = {}): Notice {
  const m = /^n(\d+)$/.exec(String(id ?? ""));
  const live = prune(dir, now ?? Date.now());
  const notice = m ? live.find((x) => x.id === id) : null;
  if (!notice) throw new NoticeError(`no live notice ${id} (${toolCmd.prd} notices lists them)`);
  gone(join(dir, `${id}.json`));
  return notice;
}

/** "45s", "12m", "3h" until iso (0s once past). */
export const left = (iso: string, now: number = Date.now()): string =>
  age(new Date(now).toISOString(), Date.parse(iso));

/** One notice as a line: id, session, topic, age, time left, the text. */
export function formatNotice(n: Notice, now: number = Date.now()): string {
  return `${n.id}  ${n.session ?? "-"}  ${n.topic ?? "-"}  ${age(n.postedAt, now)} ago, ${left(n.expiresAt, now)} left: ${n.text}`;
}

/** The `notices` listing. */
export function formatNotices(notices: Notice[], now: number = Date.now()): string {
  if (!notices.length) return "No live notices.";
  return notices.map((n) => formatNotice(n, now)).join("\n");
}

/**
 * What a gated command (check, sync, slice, browser, pr, ready, land) prints
 * first: other sessions' live notices, newest first, at most `max` lines in all
 * (the last says how many more there are). Nothing when there are none.
 * `seen` holds ids already shown to the caller: they are left out, and the
 * "… and N more" line counts only the unshown ones.
 * NOTICES: oldest first (listNotices). SELF: the calling session (its own are left out).
 * `shown`, when given, receives the ids the lines print. `tool`: the command the last line
 * names (default: the config's).
 */
export function gateLines(
  notices: Notice[],
  self: string | null,
  {
    now = Date.now(),
    max = 5,
    seen = null,
    shown = [],
    tool,
  }: { now?: number; max?: number; seen?: Set<string> | null; shown?: string[]; tool?: string } = {},
): string[] {
  const others = notices.filter((n) => (!self || n.session !== self) && !seen?.has(n.id)).reverse();
  if (!others.length) return [];
  const line = (n: Notice): string =>
    `notice ${n.id} from ${n.session ?? "-"} (${n.topic ?? "-"}, ${age(n.postedAt, now)} ago): ${n.text}`;
  const printed = others.length <= max ? others : others.slice(0, max - 1);
  shown.push(...printed.map((n) => n.id));
  const lines = printed.map(line);
  if (printed.length === others.length) return lines;
  return [...lines, `… and ${others.length - printed.length} more: ${tool ?? toolCmd.prd} notices`];
}

/** Where the ids shown to each session are kept: `<dir>/.seen/<session>.json`. */
const SEEN_DIR = ".seen";
const seenFile = (dir: string, session: string): string =>
  join(dir, SEEN_DIR, `${encodeURIComponent(session)}.json`);

const readSeen = (file: string): string[] => {
  try {
    const ids: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch (e) {
    if (errCode(e) === "ENOENT" || e instanceof SyntaxError) return [];
    throw e;
  }
};

/**
 * The gate lines for a session, printing each notice to it only once: the ids
 * shown are kept per session in the notices dir, so a later call (another step,
 * a `job wait` re-attach) leaves them out. Ids are never reused, and the kept
 * list drops ids no longer live. With no session, every call lists every live
 * notice (gateLines alone).
 */
export function sessionGateLines(
  dir: string,
  self: string | null,
  { now, max, tool }: { now?: number; max?: number; tool?: string } = {},
): string[] {
  const at = now ?? Date.now();
  const live = listNotices(dir, { now: at });
  if (!self) return gateLines(live, null, { now: at, max, tool });
  const file = seenFile(dir, self);
  const liveIds = new Set(live.map((n) => n.id));
  const before = readSeen(file).filter((id) => liveIds.has(id));
  const shown: string[] = [];
  const lines = gateLines(live, self, { now: at, max, seen: new Set(before), shown, tool });
  if (shown.length) {
    mkdirSync(join(dir, SEEN_DIR), { recursive: true });
    const tmp = tmpName(join(dir, SEEN_DIR));
    writeFileSync(tmp, JSON.stringify([...before, ...shown]) + "\n");
    renameSync(tmp, file);
  }
  return lines;
}

/** `status`'s part: the live notices' count, or "" when there are none. */
export function statusPart(notices: Notice[]): string {
  if (!notices.length) return "";
  return `NOTICES: ${notices.length} (${toolCmd.prd} notices)\n`;
}
