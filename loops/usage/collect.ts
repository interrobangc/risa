// A topic's token rows from its sessions' logs (RISA-560). Where a program keeps its logs and what one
// says of its use are providers'; what is not in a log is handed in (SessionFacts).
//
// A topic's logs are those of its worktrees' sessions (<main>/.loops/<topic>, plan-<topic>,
// <topic>-<n>) and of their subagents, under every account on the machine (logRoots, RISA-1891). A
// plan-<topic> folder is the planning only while plan-<topic> is no topic of its own (isTopic). One
// folder can hold two topics' sessions (.loops/forms-3 was forms' slice 3, then topic forms-3's own),
// so each session file is judged by its own branch, its subagents going with it (RISA-4712):
// transcriptRows gives the message ids it left out as another's.
//
// A program that keeps no folder a worktree counts too (looseRows; Codex): each of its logs whose working
// folder is one of the topic's worktrees gives a row per reply, tied to planning, a slice, orchestration
// or the builder by that folder as the others' rows are.
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { adapterFor, adapters } from "../providers/door.ts";
import type { LogFile } from "../providers/door.ts";
import { attribute, mergeRows, rowsOf } from "./rows.ts";
import type { RoleOf, Row, Session } from "./rows.ts";

/** What a log doesn't say of a session: whether NAME is a topic, and the role a first prompt opens with. */
export type SessionFacts = { isTopic: (name: string) => boolean; roleOf: RoleOf };

/** The start of SINCE's UTC day in ms, else 0 (no range). */
const startOf = (since: string | undefined) => (since ? Date.parse(`${since}T00:00:00Z`) : 0);

/** A folder the logs of one worktree's sessions are in, and the program that wrote them. */
export type LogFolder = { cli: string; folder: string };

/** A folder each program keeps its logs under: every account's. Throws MachineConfigError when the machine config doesn't load. */
export type LogRoot = { cli: string; dir: string };
export const logRoots = (env: NodeJS.ProcessEnv = process.env): LogRoot[] =>
  adapters().flatMap(({ id: cli, wrote }) => wrote.roots(env).map((dir) => ({ cli, dir })));

/** FILES of program CLI read, as the worktree named WORKTREE's, each row with its session's log. */
export const readFiles = (files: LogFile[], cli: string, worktree: string) =>
  files.map(({ path, session }) => {
    const { wrote } = adapterFor(cli);
    const used = wrote.usage(path);
    const agent = path !== session;
    const about = { file: path, worktree, agent, description: agent ? wrote.described(path) : undefined };
    return { malformed: used.malformed, rows: rowsOf(used, about).map((r) => ({ ...r, session })) };
  });

/**
 * The transcript files of one of TOPIC's worktree folders (topicFolders'; SLICE as there), split
 * by each session's own branch (theirs), its subagents with it: `own`, TOPIC's, and `others`,
 * another topic's whose worktree had the same name (RISA-4712). A session on no branch is the
 * folder's: judged by the first branch another session there names. With SINCE, a file last
 * written before its day is in neither.
 */
export function splitFolder(
  { cli, folder, slice }: LogFolder & { slice?: string },
  topic: string,
  { since, kinds = branchKinds() }: { since?: string; kinds?: ReturnType<typeof branchKinds> } = {},
) {
  const judged = new Map<string, boolean>();
  let ofFolder: string | null | undefined;
  const isOther = (session: string) => {
    let other = judged.get(session);
    if (other === undefined) {
      const own = adapterFor(cli).wrote.place(session).branch;
      const branch = named(own) ? own : (ofFolder ??= branchesOf({ cli, folder }).find(named) ?? own);
      judged.set(session, (other = theirs(branch, slice, topic, kinds)));
    }
    return other;
  };
  const files = adapterFor(cli).wrote.logs(folder, { since: startOf(since) });
  return {
    own: files.filter((f) => !isOther(f.session)),
    others: files.filter((f) => isOther(f.session)),
  };
}

/** Whether a session named BRANCH: a detached checkout's HEAD says no more of its topic than none. */
const named = (branch: string | null): branch is string => !!branch && branch !== "HEAD";

/** Each branch a folder's sessions name, once, in the logs' order. */
const branchesOf = ({ cli, folder }: LogFolder): string[] => {
  const { wrote } = adapterFor(cli);
  const branches = wrote.logs(folder, { agents: false }).map((l) => wrote.place(l.path).branch);
  return [...new Set(branches.filter((b) => b !== null))];
};

/** The log folders of MAIN's `.loops/<name>` worktrees under ROOTS, each with that name as its program spells it. */
const worktreeFolders = (main: string, roots: LogRoot[]) =>
  roots.flatMap(({ cli, dir }) =>
    adapterFor(cli)
      .wrote.folders(dir, join(main, ".loops"))
      .map((f) => ({ cli, ...f })),
  );

/**
 * The topic whose ledger reads the log folder FOLDER (its sessions on that topic's
 * prd, plan or slice branch, in one of MAIN's `.loops` worktrees, as findTopics and
 * topicFolders map them; the first one a session names), else null: a hotfix worktree's, the main checkout's or another
 * repo's folder is no topic's.
 */
export function folderTopic(main: string, { cli, folder }: LogFolder, kinds = branchKinds()) {
  if (!worktreeFolders(main, [{ cli, dir: dirname(folder) }]).some((f) => f.folder === folder)) return null;
  for (const branch of branchesOf({ cli, folder })) {
    const topic = kinds.nameOf(branch, "prd") || kinds.nameOf(branch, "plan") || kinds.sliceOf(branch)?.topic;
    if (topic) return topic;
  }
  return null;
}

/**
 * TOPIC's worktree a `.loops` worktree named REST is (WANT: TOPIC as REST spells it):
 * TOPIC, plan-<topic> unless PLANTOPIC, or <topic>-<n> with its slice n; null for none.
 */
function worktreeNamed(rest: string, want: string, topic: string, planTopic: boolean) {
  if (rest === want) return { worktree: topic };
  if (rest === `plan-${want}`) return planTopic ? null : { worktree: `plan-${topic}` };
  const slice = rest.startsWith(`${want}-`) ? /^(\d+)$/.exec(rest.slice(want.length + 1))?.[1] : undefined;
  return slice ? { worktree: `${topic}-${slice}`, slice } : null;
}

/**
 * Whether a worktree's session's BRANCH says it is another kind's: a <topic>-<n> worktree
 * (SLICE n) whose branch isn't TOPIC's slice n (topic <topic>-<n>'s own, say), or the
 * topic's or plan worktree on a slice branch. No branch: TOPIC's.
 */
function theirs(branch: string | null, slice: string | undefined, topic: string, kinds = branchKinds()) {
  const s = kinds.sliceOf(branch);
  return slice ? !!branch && !(s?.topic === topic && s.n === slice) : !!s;
}

/** Whether a folder has a log last written on or after SINCE's day (every folder, with none given). */
const writtenOn = ({ cli, folder }: LogFolder, since: string | undefined) =>
  !since || adapterFor(cli).wrote.logs(folder, { since: startOf(since) }).length > 0;

/**
 * The log folders of TOPIC's worktrees under ROOTS (logRoots), each with its
 * worktree's name, and its slice for a <topic>-<n> one: by the name alone, so one may hold
 * another topic's sessions (topic <topic>-<n>'s own, say), which splitFolder parts. The
 * plan-<topic> folder is left out when PLANTOPIC (plan-<topic> is a topic of its own). With
 * SINCE, so is a folder with no log written on or after its day.
 */
export function topicFolders(
  main: string,
  topic: string,
  roots: LogRoot[],
  kinds: ReturnType<typeof branchKinds>,
  planTopic: boolean,
  since: string | undefined = undefined,
) {
  return worktreeFolders(main, roots).flatMap(({ cli, folder, name }) => {
    const named = worktreeNamed(name, adapterFor(cli).wrote.folderName(topic), topic, planTopic);
    return named && writtenOn({ cli, folder }, since) ? [{ cli, folder, ...named }] : [];
  });
}

/**
 * The topics with log folders under ROOTS (logRoots), by each of their sessions' prd or plan branch.
 * With SINCE (YYYY-MM-DD), only folders with a log written on or after its
 * day count: a topic with none left has no row in the range.
 */
export function findTopics(
  main: string,
  roots: LogRoot[],
  kinds = branchKinds(),
  since: string | undefined = undefined,
) {
  const found = new Set<string>();
  for (const f of worktreeFolders(main, roots)) {
    if (!writtenOn(f, since)) continue;
    for (const branch of branchesOf(f)) {
      const topic = kinds.nameOf(branch, "prd") ?? kinds.nameOf(branch, "plan");
      if (topic) found.add(topic);
    }
  }
  return [...found].sort();
}

/**
 * TOPIC's transcript rows (attributed, one per message id, from every account's projects
 * folder: logRoots; and the logs in none: looseRows), the malformed count, the files read,
 * and `others`: the ids of the messages in its folders' logs that are another topic's (splitFolder,
 * looseRows) and in none of its own, which a row stored under TOPIC may carry. With SINCE (YYYY-MM-DD), a file last written before its day isn't read.
 * ISTOPIC and ROLEOF are the caller's (SessionFacts), always asked for.
 */
export function transcriptRows(
  main: string,
  topic: string,
  { env = process.env, since, isTopic, roleOf }: SessionFacts & { env?: NodeJS.ProcessEnv; since?: string },
) {
  const kinds = branchKinds();
  const planTopic = isTopic(`plan-${topic}`);
  const others = new Set<string>();
  const roots = logRoots(env);
  // The own worktree's sessions in every account, those last written before SINCE too: a reviewer's
  // builder may be one.
  const sessions: Session[] = topicFolders(main, topic, roots, kinds, planTopic)
    .filter((f) => f.worktree === topic)
    .flatMap((f) =>
      splitFolder(f, topic, { kinds }).own.flatMap((l) =>
        l.path === l.session ? [{ ...l, cli: f.cli }] : [],
      ),
    )
    .map(({ cli, path }) => ({ session: path, ...adapterFor(cli).wrote.opening(path) }));
  const parsed = [
    ...topicFolders(main, topic, roots, kinds, planTopic, since).flatMap((f) => {
      const { own, others: left } = splitFolder(f, topic, { since, kinds });
      for (const p of readFiles(left, f.cli, f.worktree)) for (const r of p.rows) others.add(r.id);
      return readFiles(own, f.cli, f.worktree);
    }),
    ...looseRows(main, topic, roots, { since, planTopic, kinds, others, sessions, roleOf }),
  ];
  const fresh = attribute(
    parsed.flatMap((p) => p.rows),
    topic,
    { planTopic, sessions, roleOf },
  );
  for (const r of fresh) others.delete(r.id);
  return {
    rows: mergeRows(fresh),
    malformed: parsed.reduce((n, p) => n + p.malformed, 0),
    files: parsed.length,
    others,
  };
}

/** PATH's real path, else PATH itself (a folder not made yet). */
const realOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The worktree name (TOPIC, plan-<topic> unless PLANTOPIC, <topic>-<n>) of a log's
 * working folder CWD among MAIN's `.loops` worktrees (a folder inside one counts as it),
 * else null; `other` when its git BRANCH says the log is another topic's, as splitFolder
 * judges a Claude session (worktreeNamed, theirs).
 */
function cwdWorktree(
  main: string,
  topic: string,
  cwd: string | null,
  branch: string | null,
  kinds = branchKinds(),
  planTopic = false,
) {
  if (!cwd) return null;
  for (const root of new Set([join(main, ".loops"), join(realOr(main), ".loops")])) {
    if (!cwd.startsWith(`${root}/`)) continue;
    const named = worktreeNamed(cwd.slice(root.length + 1).split("/")[0], topic, topic, planTopic);
    if (named) return { worktree: named.worktree, other: theirs(branch, named.slice, topic, kinds) };
  }
  return null;
}

/**
 * TOPIC's logs under ROOTS that are in no worktree's folder (Codex's), as transcriptRows' parsed
 * shape: each whose working folder is one of TOPIC's worktrees, not another kind's by its branch
 * (cwdWorktree). With SINCE (YYYY-MM-DD), a
 * log last written before its day isn't read. The row ids of the logs
 * left out as another topic's go into OTHERS, and each log in TOPIC's own worktree into SESSIONS (one last
 * written before SINCE too, when a session there names no role).
 */
function looseRows(
  main: string,
  topic: string,
  roots: LogRoot[],
  {
    since,
    planTopic,
    kinds,
    others,
    sessions,
    roleOf,
  }: {
    since?: string;
    planTopic: boolean;
    kinds: ReturnType<typeof branchKinds>;
    others: Set<string>;
    sessions: Session[];
    roleOf: RoleOf;
  },
) {
  const from = startOf(since);
  const out: { rows: Row[]; malformed: number }[] = [];
  const loose = (at: number) =>
    roots.flatMap(({ cli, dir }) =>
      adapterFor(cli)
        .wrote.loose(dir, at)
        .map((log) => ({ cli, log })),
    );
  /** WHAT read of a log; null when it is gone since the listing. */
  const read = <T>(what: () => T): T | null => {
    try {
      return what();
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null; // fallback: a log removed since the listing
      throw e;
    }
  };
  const worktreeOf = ({ cli, log }: { cli: string; log: string }, whole: boolean) => {
    const place = read(() => adapterFor(cli).wrote.place(log, { whole }));
    return place && cwdWorktree(main, topic, place.cwd, place.branch, kinds, planTopic);
  };
  const files = loose(from);
  for (const file of files) {
    const at = worktreeOf(file, true);
    const used = at && read(() => adapterFor(file.cli).wrote.usage(file.log));
    if (!used) continue;
    if (at.other) {
      for (const r of used.replies) others.add(r.id);
      continue;
    }
    const { worktree } = at;
    if (worktree === topic) sessions.push({ session: file.log, prompt: used.prompt, start: used.start });
    // A row is its session's: its prompt is in SESSIONS, never on it.
    const rows = rowsOf(used, { file: file.log, worktree }).map(({ prompt: _, ...r }) => ({
      ...r,
      session: file.log,
    }));
    out.push({ rows, malformed: used.malformed });
  }
  // A session in the range with no role of its own may follow a builder whose log is older: those
  // logs of TOPIC's own worktree give their prompt and start, never a row.
  if (from && sessions.some((s) => !roleOf(s.prompt))) {
    const seen = new Set(files.map((f) => f.log));
    for (const file of loose(0).filter((f) => !seen.has(f.log))) {
      const at = worktreeOf(file, false);
      if (!at || at.other || at.worktree !== topic) continue;
      const opening = read(() => adapterFor(file.cli).wrote.opening(file.log));
      if (opening) sessions.push({ session: file.log, ...opening });
    }
  }
  return out;
}
