// What tidy is told and what it answers: the facts its collector gathers (loops/commands/tidy-sources.ts), the
// lists its sorter gives (./tidy.ts), and the ages and bounds both go by.
import { branchKinds } from "../config/config.ts";

/** Tickets younger than this are left alone: their holder may still be writing its pid. */
export const TICKET_GRACE_SECS = 60;
/** Browser-hang logs older than this go. */
export const HANG_LOG_DAYS = 7;
/** A loose file at the top of .loops/ unmodified this many days or more is removed. */
export const LOOSE_FILE_DAYS = 7;
/** A simulator older than every session is reported once up this long: one just booted by hand isn't. */
export const SIMULATOR_SECS = 3600;
/** And any, once up this long: a session that lives for days would hide it else. */
export const SIMULATOR_LONG_SECS = 86400;
/** A ci/ ref with no run going may go once it's this old. */
export const CI_REF_SECS = 86400;
/** A session's temp folder may go once nothing in it changed for this long. */
export const SESSION_TMP_SECS = 86400;
/**
 * The most entries one list reads across the sessions' temp folders (RISA-4038): proving a
 * folder old reads its whole tree, and a machine's ~/.risa/tmp held near a million entries.
 */
export const TMP_WALK_ENTRIES = 50_000;
/** The most entries one list reads of a single temp folder: past it, its top level ages it. */
export const TMP_FOLDER_ENTRIES = 5_000;
/**
 * A dead headless record is marked ended only once neither it nor its start changed for this
 * long: a session just started may not have its daemon row yet (RISA-3360).
 */
export const DEAD_RECORD_SECS = 3600;
/**
 * How long the record of a background session with no worktree stays once it died without an end: its program may
 * bring the conversation back (`claude respawn`), which then has its record, and so its mail, again (RISA-6327).
 */
export const REVIVABLE_SECS = 7 * 86_400;
/** The newest releases by version, always kept. */
export const RELEASE_KEEP = 8;
/** The release folders' names: nothing Risa makes is named otherwise. */
export const RELEASE_NAME = /^v\d+\.\d+\.\d+$/;
/** What the collector reads by, for a caller past the door. */
export const tidyLimits = () => ({
  LOOSE_FILE_DAYS,
  RELEASE_NAME,
  SESSION_TMP_SECS,
  TMP_FOLDER_ENTRIES,
  TMP_WALK_ENTRIES,
});
/** Item statuses `backlog archive` moves out. */
export const ARCHIVABLE = ["landed", "staging", "live", "dropped"];
/** The long-lived branches tidy never lists: the trunk and the protected ones (dev, main, staging here). */
export const protectedBranches = () => branchKinds().kept;

export interface TidyWorktree {
  /** its directory in .loops */
  name: string;
  /** "" for a detached checkout */
  branch: string;
  /** a store topic's planner checkout (plan-<topic>), detached at the trunk */
  detached?: boolean;
  /** a detached one's `plans status`: saved, unsaved: <kinds>; null when unread */
  plans?: string | null;
  /** a slice whose tip is merged into its prd/ branch */
  merged?: boolean;
  /** its tip is a merged parent of a merge commit in dev */
  landed?: boolean;
  /** a merged slice its wave still needs, and why */
  held?: string;
  /** its tip is in dev (nothing dev lacks) */
  level?: boolean;
  dirty?: boolean;
  /** what is running in it (a process, a server, a lease), if anything */
  busy?: string;
}

export interface TidySession {
  /** prd-<topic>, plan-<topic>, hotfix-<name>, backlog, recover */
  name: string;
  live: boolean;
  rotating?: boolean;
  /** the worktree it belongs to, null when unknown */
  worktree?: string | null;
  /** a backlog or recovery session: it runs in the main checkout */
  worktreeless?: boolean;
  worktreeExists?: boolean;
  /** its worktree's branch, when that exists */
  branch?: string;
  /** that branch's tip landed in dev */
  landed?: boolean;
  /** a headless session's record (record.ts isHeadless) */
  headless?: boolean;
  /** the record has `ended` */
  ended?: boolean;
  /** liveState's verdict */
  state?: "live" | "dead" | "unknown";
  /** the record's pid */
  pid?: number;
  /** since its record file or its start last changed, the newer; null when unreadable */
  ageSecs?: number | null;
}

export interface TidyBranch {
  name: string;
  /** checked out in some worktree */
  worktree: boolean;
  /** the branch it merges into */
  parent: string;
  /** merged into its parent */
  merged: boolean;
  /** a slice/ branch whose tip is in the configured trunk */
  inTrunk?: boolean;
}

export interface TidyLock {
  kind: "slot" | "lease" | string;
  path: string;
  alive: boolean;
  holder?: string;
  pid?: number | null;
  ageSecs?: number | null;
}

export interface TidyRelease {
  /** its folder's name, v<major>.<minor>.<patch> */
  name: string;
  path: string;
  /** a worktree (its .git a file), else a clone */
  worktree: boolean;
  /** a worktree's owning clone */
  owner?: string;
  /** its git status is empty */
  clean: boolean;
  /** why it isn't clean (changes, no .git, a status that can't be read) */
  unclean?: string;
}

export interface TidyReleases {
  /** the releases folder */
  dir: string;
  folders: TidyRelease[];
  /** the folders in use, each with why */
  keep: { name: string; why: string }[];
  /** why the keep set is unknown: every release stays */
  unknown?: string;
}

export interface TidyLoose {
  /** its name in .loops/ */
  name: string;
  path: string;
  /** a folder, else a file */
  dir: boolean;
  /** a file's time since its last change; null when unreadable */
  ageSecs?: number | null;
  /** a folder that is a registered worktree; null when unreadable */
  worktree?: boolean | null;
}

/** The pictures of phone chat's messages that may go, on this machine and on the hub. */
export interface TidyPictures {
  /** a message's folder past its days, or a half-written file (messaging's stalePictures) */
  files: { path: string; kind: "folder" | "half"; ageSecs: number }[];
  /** how many on the hub have no waiting message */
  strays: number;
  /** what couldn't be read, each with why */
  unread: { what: string; why: string }[];
}

/** The copies of files agents sent the user that may go, on this machine and on the hub. */
export interface TidySentFiles {
  /** a copy or what is said of one past its days, or a half-written file (messaging's staleStaged) */
  files: { path: string; kind: "data" | "json" | "half"; ageSecs: number }[];
  /** how many copies on the hub are past their days */
  copies: number;
  /** what couldn't be read, each with why */
  unread: { what: string; why: string }[];
}

/** The previews on this machine that may go. */
export interface TidyPreviews {
  /** a preview past its days, or a copy cut short (preview's stalePreviews) */
  stale: { path: string; kind: "preview" | "half"; ageSecs: number }[];
  /** why the folder couldn't be read */
  unread?: string;
}

/** An iOS simulator up on this machine. */
export interface TidySimulator {
  /** its id, as simctl names it */
  device: string;
  bootedMs: number;
  /** every session running on the machine now began after it booted */
  outlived: boolean;
}

export interface TidyFacts {
  worktrees?: TidyWorktree[];
  sessions?: TidySession[];
  branches?: TidyBranch[];
  /** remote-tracking refs `git fetch --prune` would drop */
  staleRemotes?: string[];
  /** quarantine entries whose item is done */
  quarantineDone?: { file: string; name: string; item: string }[];
  /** ci/ refs on origin; a null age is unknown */
  ciRefs?: { ref: string; sha: string; ageSecs: number | null; running: boolean }[];
  locks?: TidyLock[];
  /** test databases no worktree owns (the testDb hook's orphans) */
  testDbOrphans?: string[];
  /** the stack's leftovers no worktree's stack uses (the stackLeftovers hook) */
  volumes?: { name: string; why: string }[];
  /** why the leftovers weren't read (a stack hook failed) */
  volumesSkipped?: string;
  hangLogs?: { path: string; ageSecs: number }[];
  /** the top level of the main checkout's .loops/, dot-named entries left out */
  looseFiles?: TidyLoose[];
  /** ended jobs past the keep, each with its files */
  jobs?: { id: string; state: string; age: string; paths: string[] }[];
  /** backlog items, archived ones left out */
  items?: { id: string; title?: string; status: string; prd?: string }[] | null;
  /** topics with a prd/ worktree; null when unreadable (a topic's finished items stay) */
  prdWorktrees?: string[] | null;
  registry?: { topic: string; flags: string[]; state: string; waiting: number; notes?: string }[] | null;
  /** landed topics: in landedTopics, or landedWithCode (code: true); rowDone null when it has no row */
  landed?: {
    topic: string;
    code?: boolean;
    standing?: boolean;
    worktree?: string | null;
    rowDone?: boolean | null;
  }[];
  /** the dispatcher's lock names a live pid */
  dispatcherRunning?: boolean;
  /** live claudes in a topic's worktrees */
  claudes?: { topic: string; pid: number; worktree: string }[];
  /** the config sets inbox.planning: planning files live in the store */
  planning?: boolean;
  /** branches whose tree carries plans/ files the trunk doesn't track (origin/<b> when remote) */
  planningLeaks?: { ref: string; remote: boolean; files: string[] }[];
  /** the asks folder's sent ask files (clearableAsks): ids that may go, ids written after their send, and the time since the move */
  sentAsks?: { dir: string; go: string[]; kept: string[]; age: string };
  /** the sessions' temp folders unchanged past SESSION_TMP_SECS (commands/tidy-sources-work.ts collectSessionTmp); skipped: why liveness wasn't read */
  sessionTmp?: {
    root: string;
    /** shallow: past the walk's bounds, aged by its top level alone */
    dirs: { name: string; path: string; ageSecs: number; live?: boolean; shallow?: boolean }[];
    skipped?: string;
  };
  pictures?: TidyPictures;
  sentFiles?: TidySentFiles;
  previews?: TidyPreviews;
  /** the simulators up, and what of them couldn't be read, each with why */
  simulators?: { up: TidySimulator[]; unread: { what: string; why: string }[] };
  /** the release folders and what uses them (commands/tidy-sources-machine.ts collectReleases) */
  releases?: TidyReleases;
}

export type Finding = {
  kind: string;
  target: string;
  why: string;
  how?: string;
  path?: string;
  paths?: string[];
  sha?: string;
  ids?: string[];
  kept?: string[];
  owner?: string;
  pid?: number;
};

/** Tidy's three lists: what goes, what is asked about, what stays. */
export type Lists = { safe: Finding[]; ask: Finding[]; kept: Finding[] };

/** Empty lists, for a subject to fill. */
export const none = (): Lists => ({ safe: [], ask: [], kept: [] });
