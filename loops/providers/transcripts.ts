// What a program wrote of its sessions, and how a caller asks for it: `adapter.wrote`, each
// program's own half (PAGE.md). The caller names the session or the folder; the adapter knows the
// files and their shape. Readings are returned, never stored; what a reply costs, and whose it is,
// are the caller's. Where a function takes TEXT, it stands in for the file's content.

/** One entry of a conversation: what a person typed, or what the program answered. */
export type Turn = { role: "user" | "assistant"; text: string; at: string | null };

/** One turn of a session's run: RUN the program's own id for it. N: its number in the run, where the program counts them. */
export type RunTurn = Turn & { run: string; n?: number };

/**
 * One text of a conversation's file, for a publisher: ID the program's own id for the message, BLOCK the text's place
 * in it. ROLE `hook` is what a hook added to the conversation, `unreadable` a line that couldn't be read (no text).
 */
export type LogEntry = {
  id: string;
  block: number;
  role: "user" | "assistant" | "hook" | "unreadable";
  text: string;
  at: string | null;
};

/**
 * The files one call of a program's send-a-file tool gave the user: ENTRY and AT the call's own id and time, CAPTION
 * what was said of them. SIZE and SHA256, in hex, are as they were when sent, null where the file doesn't say.
 */
export type SentFiles = {
  entry: string;
  at: string;
  caption: string | null;
  files: { path: string; size: number | null; sha256: string | null }[];
};

/**
 * The entries of a file's whole lines after byte FROM, the offset past the last one read, and the file's size before it
 * was read. SENT: the files whose sending ended in those lines; absent: none, or the program has no tool for it.
 */
export type LogEntries = { entries: LogEntry[]; end: number; size: number; sent?: SentFiles[] };

/** A finished answer to find: its HASH (saidAtStop's), the TURN it ended (null: the file's last), and the messages SETTLED before it; what is past END, how far the file is published, isn't there yet. */
export type SaidAsk = {
  hash: string;
  turn: string | null;
  settled: string[];
  end: number;
  /** The note's own id: a program that gave the message's own there finds that message alone. */
  stop?: string;
};

export type TailOptions = {
  turns?: number;
  chars?: number;
  chunk?: number;
  maxBytes?: number;
  log?: (line: string) => void;
};

/** TAIL: a last line with no newline counts as one, where nothing else is left: its writer is gone. */
export type TurnsOptions = { from?: number; maxBytes?: number; tail?: boolean; log?: (line: string) => void };

/** What a session's log says of its account's login, in ms, and that account's folder. */
export type LoginSigns = { refusedAt: number | null; goodAt: number | null };

/** What a session's turns are found by. FILES: the folder its launch kept its files in. */
export type SessionLog = {
  name?: string;
  files?: string;
  sessionId?: string | null;
  transcript?: unknown;
  pid?: unknown;
};

/**
 * The files of a program that writes its turns itself, one a session in the folder its launch
 * kept its files in, with the reply being written beside it: a publisher sends them and, once the
 * session is gone, sets them aside and removes them.
 */
export type TurnFiles = {
  file(dir: string, name: string): string;
  /** The session a file's base name is the turns of, null for any other file, one set aside among them. */
  session(base: string): string | null;
  draft(dir: string, name: string): string;
  aside(dir: string, name: string, stamp: string): string;
  asideSession(base: string): string | null;
  /** The session and the stamp of a file set aside by a release that named it otherwise; null for any other. */
  oldAside(base: string): { session: string; stamp: string } | null;
};

/** One log file: SESSION the log of the session it belongs to, itself or, for a subagent's, its parent's. */
export type LogFile = { path: string; session: string };

/** One billed reply: its tokens apart, input without what the cache gave. */
export type Reply = {
  id: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  /** Every cache write; the two after it, those kept 5 minutes and an hour. */
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  at: string | null;
  /** Its place among the replies by when each began; they are listed by when each ended. */
  begun: number;
  /** The shell commands it ran. */
  commands: string[];
};

/** A log's replies, how many lines weren't readable, its first prompt and its start (ISO, else ""). */
export type UsageLog = { replies: Reply[]; malformed: number; prompt: string; start: string };

/** A shell command the person or the program's permission layer refused. */
export type Refused = { id: string; time: string; command: string };

/** A subagent's run, read from its log. */
export type AgentRun = {
  /** Its first message. */
  prompt: string;
  /** What it read of the files that message names, in order. */
  briefs: string[];
  /** The report it handed back, when that ended it. */
  handedBack: string | null;
  /** The last text it said. */
  lastText: string | null;
  /** The ids of its background work still out. */
  waiting: string[];
};

/** A checkout's move: FROM and TO its folder, OTHERS the other checkouts' (a name may be theirs), HOMES every account's folder. */
export type CheckoutMove = {
  from: string;
  to: string;
  home: string;
  state: string;
  homes: string[];
  others: string[];
};

/** How a program's files follow a moved checkout. */
export type Follow = {
  /** The accounts' folders that are there, one per real path: the default one, those ENV names, and NAMED, the machine config's (absolute or `~/…`). */
  homes(ask: { named: string[]; env: Record<string, string | undefined> }): string[];
  /** An account folder's state file. */
  state(home: string, env: Record<string, string | undefined>): string;
  /** The folders in HOME (full paths) that look like the checkout's and are left as they are. */
  left(home: string, move: { from: string; to: string }, others: string[]): string[];
  /** Renames what is the checkout's in the account's folder: how much changed, and the folders left (full paths). */
  move(move: CheckoutMove): { changed: number; notMoved: string[]; leftBehind: string[] };
  /** What gives a log's path after the move; one that isn't the checkout's as it was. */
  paths(move: { from: string; to: string }): (file: string) => string;
};

/** A launch's conversation, by its program's id, and the file it is read from. */
export type LaunchLog = { conversation: string; transcript: string };

/** An answer of TURN's that may be missing in its file: its id, the hash of what it SAID, and when; `noted` forgets it. */
export type LostAnswer = {
  conversation: string;
  turn: string;
  id: string;
  said: string;
  at: number;
  noted(): void;
};

/** Everything asked of what a program wrote. */
export interface Written {
  // A session.
  /** The program's id for the session's run, or null when nothing says it. */
  run(session: SessionLog): string | null;
  /**
   * The full id of the model the session runs on now, by its last answer or its driver's own word, a switch made in it
   * followed; null when nothing says it yet. Throws when what would say it can't be read, a missing file too.
   */
  model(session: SessionLog): string | null;
  /** The file a session's turns are read from (`turns`), or null when it has none. */
  turnsFile(session: SessionLog): string | null;
  /** Set for a program that writes its turns itself. */
  readonly turnFiles: TurnFiles | null;
  /**
   * FILE's turns after byte FROM, and the offset just past the last whole line read (FROM when
   * there is none). A missing file is no turns; any other read error throws.
   */
  turns(file: string, opts?: TurnsOptions): { turns: RunTurn[]; end: number };
  /** FILE's entries after byte FROM. Throws when it can't be read, a missing one too. Null for a program whose file gives none. */
  readonly entries:
    ((file: string, opts?: { from?: number; maxBytes?: number; tail?: boolean }) => LogEntries) | null;
  /** The id of the message in FILE that is the answer asked for, or null when it isn't there. Null as `entries` is. */
  readonly said: ((file: string, ask: SaidAsk) => string | null) | null;
  /**
   * Removes a conversation's FILE that is Risa's own copy, once nobody needs it. None for a program whose file is its
   * own; a file that has it may be made anew under the same name.
   */
  readonly discard?: (file: string) => void;
  /** With `discard`: the file NAME's launch LAUNCHID has its conversation in, in the folder its launch kept its FILES in. */
  readonly launchFile?: (files: string, name: string, launchId: string) => string;
  /** With `discard`: NAME's launch LAUNCHID's conversation and its file, in the folder its launch kept its FILES in; null: nothing was said yet. */
  readonly launchLog?: (files: string, name: string, launchId: string) => LaunchLog | null;
  /** With `discard`: the answers that couldn't be written to FILE at once, and may be missing in it. */
  readonly lost?: (file: string) => LostAnswer[];
  /** The last turns of a session's log, oldest first. Never throws: an unreadable one is [], told to LOG. */
  tail(file: string, opts?: TailOptions): Turn[];
  /** The context size a log ends on, null when it says none. AGENT: it is a subagent's. */
  size(file: string, opts?: { agent?: boolean }): number | null;
  /** The log's login signs with its account's folder, null when it is in none. Throws when it can't be read. */
  loginSigns(file: string): (LoginSigns & { home: string }) | null;
  /** When the log's newest event is a notification no reply followed (ms), else null. */
  notifiedAt(file: string, text?: string): number | null;
  /** A subagent's own log, from what its hook was handed (hook-input.ts); null when nothing says where it is. */
  agentLog(of: { agent: string; agentTranscript: string | null; transcript: string | null }): string | null;
  /** A subagent's run. Throws when the log can't be read. */
  agentRun(file: string, text?: string): AgentRun;
  /** The shell commands refused in a log that WANTED keeps; HINT is text every such command holds. */
  refused(
    file: string,
    ask: { wanted: (command: string) => boolean; hint: string },
    text?: string,
  ): Refused[];

  // Where the logs are.
  /** The folder the account ENV names keeps its logs under. */
  root(env?: NodeJS.ProcessEnv): string;
  /** That folder of every account on this machine. Throws when the machine's config doesn't load. */
  roots(env?: NodeJS.ProcessEnv): string[];
  /** The name the program gives a working folder's logs. */
  folderName(dir: string): string;
  /** The folders in ROOT with the logs of a working folder in UNDER, and that one's name as folderName has it; none for a program that keeps no folder for each. */
  folders(root: string, under: string): { folder: string; name: string }[];
  /** A folder's logs last written at or after SINCE (ms); AGENTS false leaves the subagents' out. */
  logs(folder: string, opts?: { since?: number; agents?: boolean }): LogFile[];
  /** The logs under ROOT that are in no working folder's (`folders`), last written at or after SINCE (ms). */
  loose(root: string, since?: number): string[];
  /** Every log anywhere under DIR, last written at or after SINCE (ms). */
  under(dir: string, since?: number): string[];
  /** A session log's subagents' logs. */
  agentLogs(log: string): string[];
  /** Whether a session in DIR left a log under ROOT; with SESSIONID, whether that session did. */
  has(root: string, dir: string, sessionId?: string): boolean;

  // What a log says of its use.
  /** The working folder and the git branch it began on. WHOLE false reads only the log's head. */
  place(log: string, opts?: { whole?: boolean }): { cwd: string | null; branch: string | null };
  /** Its first prompt and its start (ISO, else ""), from the head where that says them. */
  opening(log: string): { prompt: string; start: string };
  /** Its replies. Throws when it can't be read. */
  usage(log: string, text?: string): UsageLog;
  /** What a subagent was described as, by its log. */
  described(log: string): string | undefined;
  /** The title a person gave the session, when its first lines hold one. */
  title(log: string): string | null;

  /** How its files follow a moved checkout, null when nothing of its names one. */
  readonly follow: Follow | null;
}
