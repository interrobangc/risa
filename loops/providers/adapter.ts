// The one interface every agent program answers (PAGE.md): a program is one file in adapters/,
// `<id>.ts`, exporting `adapter`. What one program needs and another doesn't is a capability
// (`can`) or an argument the caller hands in, never a test of which program it is.
import type { CwdsRead, ProcTable, ProcessState } from "../shared/processes.ts";
import type { AccountFacts } from "./login.ts";
import type { Written } from "./transcripts.ts";

/** What a program can do: the question to ask in place of its name. */
export type Capabilities = {
  /** Its sessions show in a remote-control client. */
  remoteControl: boolean;
  /** `send` puts a text into a running session. */
  liveInput: boolean;
  /** A terminal can attach to a running session (`attachLine`). */
  attach: boolean;
  /** It loads skills from a plugin folder. */
  skills: boolean;
  /** Its runs are bound to the folders they may write. */
  sandbox: boolean;
  /** Its use counts against an account of its own, whose limits it reports. */
  ownUsage: boolean;
  /**
   * A service of its own runs its background sessions: it may drop one, or move it to another
   * process. A program with none is judged by its process and that one's start alone.
   */
  hosted: boolean;
  /** Its sessions take a companion's command (PAGE.md). */
  companion: boolean;
  /** Its sessions run on any of the accounts the machine lists; one without runs on the one account its home is. */
  accounts: boolean;
  /** A session starts agents of its own, by the definitions its launch gives (`Launch.agents`). */
  agents: boolean;
  /** It takes a permission mode (`Launch.permissionMode`). */
  permissionMode: boolean;
  /** A running session has a socket of its own that a post reaches (`Launch.posts`). */
  posts: boolean;
  /** A command a session left running in the background wakes it at its end. */
  background: boolean;
  /** A one-off run writes its last message to `OneShot.lastMessage`; one without gives it on stdout. */
  lastMessage: boolean;
};

/** What an adapter reads of a session: its record's fields, and what the caller adds to them. */
export type RunnerRecord = {
  /** The program's id; none is Claude's. */
  cli?: string;
  pid?: number;
  /** The program's own id for the session. */
  bgId?: string;
  sessionId?: string;
  /** When its process started. */
  started?: string;
  /** The account's folder it was started under. */
  configDir?: string;
  /** Added by the caller, never a record's: the session's name, and the folder its launch kept its files in (`Launch.files`). */
  name?: string;
  files?: string;
  /** Added by the caller: the companion's command and what posts need, for a resumed session. */
  companion?: string[];
  posts?: Posts;
  /** The settings file its launch wrote. */
  settingsFile?: string;
  /** Added by the caller for a resume: where it runs, and the project's main checkout (`Launch.project`). */
  cwd?: string;
  project?: string | null;
};

/** A launch or a resume's answer: the record's fields the program knows. */
export type Launched = {
  pid: number;
  started: string;
  sessionId: string | undefined;
  bgId: string | undefined;
  configDir: string;
  /** Set for a program with a companion that takes phone chat: 1 where this launch's does, "" (a former launch's cleared) where not. */
  chat?: 1 | "";
  /** The program said no id for it, or its list had none under that one: the row is told by its session or its name. */
  guessed?: boolean;
};

/** A session's state by its program: live under a pid, gone, or unknown (the read failed). */
export type RunnerState =
  | {
      state: "live";
      pid: number;
      /** That process's start (epoch ms), when the adapter looked for it. */
      startedMs?: number;
      /** The process its service lists for it, where the one the record names was found running first. */
      listed?: number;
      status?: string | null;
      waitingFor?: unknown;
      /** Its companion (PAGE.md) kept dying: the session goes on without it. */
      companion?: "gone";
      /** The session's own log, with a gone companion. */
      log?: string;
    }
  | { state: "gone" }
  | { state: "unknown"; cause: string };

/** How a stop or a removal went: ok, or not with what the program said ("" when ok). */
export type Stopped = { ok: boolean; said: string };

/** `state`'s options, for a program whose service runs its sessions. */
export type StateOpts = {
  /** The start of the pass over many records this one is of: they share a read made since then. */
  pass?: number;
  /** The record's own process runs and is the session's: asked is only whether the service still has the session. */
  held?: boolean;
  /** With HELD: the service is asked anew, no kept read of it taken. */
  fresh?: boolean;
  /** Stands in for a look at a process. */
  probe?: (pid: number) => ProcessState;
  /** Stands in for one read of the service (tests); SINCE asks for a read made since then. */
  read?: (record: RunnerRecord, opts?: { since?: number }) => RunnerState;
};

/** How a program's processes are asked for. */
export type ProcessAsk = {
  /** Where the program's command is looked up. */
  env?: NodeJS.ProcessEnv;
  /**
   * Its service's background sessions too, whose command line doesn't name the program. Never for
   * a caller that signals what it finds: those are ended by their own stop alone (RISA-4249).
   */
  background?: boolean;
};

/** A launch whose caller died before it knew how it went. */
export type LeftLaunch = {
  name: string;
  /** Its folder's real path, and the folder its files went to (`Launch.files`). */
  cwd: string;
  files: string;
  /** The accounts' folders it may run under. */
  homes: string[];
  table: ProcTable;
  /**
   * For a launch in a folder other sessions work in too (a requested session's, in the main checkout): when it
   * began (ms), and the session ids already recorded. Only a session begun since, and none of those, is it.
   * OWN: for a dead session opened again, the conversation it had, null for none known. That one alone is surely the
   * launch's; another live one there that isn't surely older or another record's leaves it unknown.
   */
  among?: { since: number; taken: ReadonlySet<string>; own?: string | null };
  /** Reads the processes' folders (a test's stand-in). */
  cwds?: CwdsRead;
};

/** What became of it. live: FIELDS are its record's; unknown: something may run there, so nothing may be removed. */
export type LaunchFound =
  | { state: "live"; pid: number; fields: Record<string, unknown> }
  | { state: "none" }
  | { state: "unknown"; cause: string };

/** A background session of a program's service: its id there, and its process (null: not said, NaN: unreadable). */
export type OwnJob = { id: string; pid: number | null };

/**
 * What a session that takes text posted to it unattended needs: VARS in its environment say it does,
 * and HOOK, for one whose settings carry no hooks, notes where posts reach it: the command that FILE (a
 * settings file, as `Hooks.file`) runs as a turn starts, under ENV.
 */
export type Posts = {
  vars: Record<string, string>;
  hook: { file: string; env: Record<string, string> };
  /** The command the session's hooks give what happens in its conversation: one for each word. */
  hand: (event: HandEvent) => string;
  /** The command that prints the hook answer for WORD: after a compaction, or at an EnterWorktree. */
  guard: (word: GuardWord) => string;
};

/** The moments a launch is guarded at: its conversation was compacted, or it asked for a worktree of its own. */
export type GuardWord = "compacted" | "worktree";

/**
 * What a hand is told of a conversation: a prompt, a question about to open, a finished tool call, a turn's end,
 * and a turn cut off.
 */
export type HandEvent = "prompt" | "ask" | "tool" | "stop" | "cut";

/** The commands a session's hooks run. */
export type Hooks = {
  /** A settings file in the program's own form that names them, for a program that reads one; null: none. */
  file: string | null;
  /** Take FILE's hooks and status line alone, not what it permits. */
  hooksOnly?: boolean;
  /** The same for a program that is given its hooks: the script they run, and the shell script it runs through. */
  script: string;
  link: string;
  /** Further commands at a turn's end. */
  stop: string[];
};

/** The conversation a launch goes on with, in place of a fresh one; `resume` "": the program asks which. */
export type Conversation = { last: true } | { resume: string } | { id: string };

/** The words a session is opened with, read by its program: a launch's parts, and what a person gave beside them. */
export type LaunchWords = {
  model?: string;
  permissionMode?: string;
  /** The remote-control name as given; the outside may see it qualified. */
  remote?: string;
  name?: string;
  /** The only tools it has. */
  only?: string[];
  agents?: Record<string, unknown>;
  conversation?: Conversation;
  /** The id given for the conversation; beside one gone on with, its copy's. */
  id?: string;
  /** It goes on with a copy of the conversation, not that one. */
  copy?: boolean;
  prompt?: string;
  /** The rest, in their order; the prompt too, where one of them may take it as its value. */
  others: string[];
};

/** What a caller asks of a session it opens, but for its prompt. */
export type StartAsk = Pick<LaunchWords, "model" | "permissionMode" | "remote"> & {
  /** The only tools it has; null or none: every one. */
  only?: readonly string[] | null;
};

/** A launch, one shape for every program: an adapter makes it its own arguments, or refuses what it can't run. */
export type Launch = {
  name: string;
  /** The name a person sees; "" leaves it to the program. */
  display: string;
  launchId: string;
  cwd: string;
  /** The whole environment it runs under, but for the account's. */
  env: NodeJS.ProcessEnv;
  /** Of it, what the session must have whoever's service starts it, or starts it again. */
  kept: Record<string, string>;
  /** Its temp folder; none: the one it inherits. */
  tmp?: string;
  /** The account it runs on (accounts.ts); null leaves what the environment names. */
  account?: { dir: string | null } | null;
  /** The folder a program may keep the session's own files in. */
  files: string;
  prompt?: string;
  /** None: the account's own default. */
  model?: string;
  effort?: string;
  permissionMode?: string;
  /** The tools it uses without asking, and the only ones it has (none: every tool). */
  tools?: { allowed?: readonly string[]; only?: readonly string[] };
  /** The agents it may start, by name. */
  agents?: Record<string, unknown>;
  /** A plugin folder whose skills it gets. */
  plugin?: string;
  /** What it starts without, by name: `connectors`, `plugins`, `skills`. */
  drops?: readonly string[];
  hooks?: Hooks;
  posts?: Posts;
  /** Its name in a remote-control client; none: it shows in none. */
  remote?: string;
  conversation?: Conversation;
  /** Further words a person gave this program, as they are. */
  words?: string[];
  /** The project's main checkout, by which a program knows its own files of the project; null: none. */
  project?: string | null;
  /** CWD is a checkout of PROJECT's made for this session: the program is told to trust it. */
  trusted?: boolean;
  /** What ending a turn means for this run, told to a program that has to be told. */
  turnLine?: string;
  /** The user talks to the session itself: told to a program that has to be told how to ask them. */
  interactive?: boolean;
  /** Folders it may write beside CWD, for a program with a sandbox. */
  writable?: string[];
  /** It runs with no sandbox, for a program with one. */
  fullAccess?: boolean;
  /** Of `kept`, by name, what a conversation that goes on has from its own last launch in place of this one's. */
  keeps?: readonly string[];
  /** The companion's command (PAGE.md), for a program that takes one. */
  companion?: string[];
};

/** A launch in the caller's terminal, for the caller to run: the command line, and the whole environment. */
export type TerminalLaunch = { args: string[]; env: NodeJS.ProcessEnv };

/** A run of one prompt that ends with its answer. */
export type OneShot = {
  /** null: the caller puts it on the run's stdin. */
  prompt: string | null;
  cwd: string;
  model?: string;
  effort?: string;
  /** What ending its turn means, told to a program that has to be told. */
  turnLine: string;
  sandbox: "read-only" | "workspace-write";
  /** The file its last message goes to, where the program writes one; else the answer is its stdout. */
  lastMessage?: string;
  /** The only tools it has (none: every tool), and what it starts without (`Launch.drops`). */
  only?: readonly string[];
  drops?: readonly string[];
  /** It takes no server from the machine or the project, and leaves no conversation behind. */
  alone?: boolean;
  /** The agents it may run as, by name, and the one it is. */
  agents?: Record<string, unknown>;
  agent?: string;
  permissionMode?: string;
  /** The hook script its hooks run. */
  hook: string;
  /** The shell script a hook runs that one through, for a program that is given its hooks. */
  hookLink: string;
  /** Risa's own folders, and the caller's, that a workspace-write run may write beside CWD. */
  homeFolders?: string[];
  writable?: string[];
  env?: NodeJS.ProcessEnv;
};

/**
 * What a caller knows of a start before any launch: where it runs, and what it would be given.
 * What isn't said isn't judged.
 */
export type StartShape = {
  /** It opens in the caller's terminal, not in the background. */
  terminal?: boolean;
  /** It has a fixed list of tools (`Launch.tools.only`). */
  tools?: boolean;
  /** It goes on with a conversation. */
  conversation?: boolean;
  /** It is given a remote-control name. */
  remote?: boolean;
  permissionMode?: boolean;
  /** Further words a person gave. */
  words?: readonly string[];
  /** Whether it has a prompt; unsaid: one is to come. */
  prompt?: boolean;
};

/** The models a program runs, by their names as a person writes them. */
export type Models = {
  /** Whether it runs a model of NAME. */
  runs(name: string): boolean;
  /** A few names it runs, for a refusal's text. */
  readonly named: readonly string[];
};

export interface Adapter {
  /** The program's id: its file's name, and a record's `cli`. */
  readonly id: string;
  /** What a person calls it. */
  readonly label: string;
  readonly can: Capabilities;
  /** Which models it runs: the program of a model is the one that says so (registry.ts `programOfModel`). */
  readonly models: Models;
  /**
   * Why it can't run a start of SHAPE, or null; nothing is launched. A launch of that shape is
   * refused for the same reason: both read one rule.
   */
  refusal(shape: StartShape): string | null;
  /** The hook events, for a program with `can.posts`, at which a session's socket can be noted: those `Launch.posts`' hook runs on. */
  readonly postEvents?: readonly string[];
  /** What it wrote of its sessions, and where (transcripts.ts). */
  readonly wrote: Written;
  /** Its accounts: their logins and plans (login.ts). */
  readonly account: AccountFacts;
  /** The variables it gives the shells of a session: a session started from one must have none of them. */
  readonly sessionVars: readonly string[];
  /** WORDS read as a launch's. Throws on what it doesn't take, naming it. */
  words(words: readonly string[]): LaunchWords;
  /**
   * The words that ask for START, the other way round from `words`; what the program doesn't take
   * (`can`) is left out. The prompt is the caller's to put last: most are a shell's `"$(…)"`.
   */
  startWords(start: StartAsk): string[];
  /**
   * What follows the remote-control flag on a process's command line (ps's), to the line's end, or
   * null without one: ps shows no quotes, so where the name ends is for the caller to tell.
   */
  remoteName(args: string): string | null;
  /** The command a session starts as, for its record: the words it was given follow. */
  command(background: boolean, env?: NodeJS.ProcessEnv): string;
  /** Why the program ENV finds is missing or too old for what a launch gives it, or what kept it from being asked; neither: it will do. */
  version(env?: NodeJS.ProcessEnv): { problem?: string; skipped?: string };
  /** The command line and the environment of a launch in the caller's terminal. */
  terminal(launch: Launch): TerminalLaunch;
  /** A session started in the background. */
  launch(launch: Launch): Launched & Record<string, unknown>;
  /** A session that has ended, started again on its conversation with PROMPT. */
  resume(record: RunnerRecord, prompt: string, anew?: Launch): Launched & Record<string, unknown>;
  /**
   * TEXT into a running session; throws a Refusal when it takes none. SENDING is called once, just before the session
   * is first given it: after that call a failure doesn't say whether it had it, before it the session had nothing.
   */
  send(record: RunnerRecord, text: string, sending: () => void): void;
  stop(record: RunnerRecord): Stopped;
  /** Takes an ended session off the program's own list, its conversation kept. */
  remove(record: RunnerRecord): Stopped;
  /** Whether the program runs the record's session now, and under which process. */
  state(record: RunnerRecord, opts?: StateOpts): RunnerState;
  /**
   * For a caller about to ask `state` of many records: what those answers read, read for all their accounts
   * side by side and kept as a read of `state`'s own is. A read that fails keeps nothing: `state` reads it then.
   */
  readAhead?(records: RunnerRecord[]): Promise<void>;
  /** How many times this process has had the program list an account's sessions, for `state` and `readAhead`, by the account's folder ("": the default). */
  listings?(): Map<string, number>;
  /** Whether a process's command line (ps's) is the program's. */
  ours(args: string, ask?: ProcessAsk): boolean;
  /** The conversation a process of the program's runs, by its command line, else by the ENV its shells have; null: neither says. */
  conversationOf(args: string, env: NodeJS.ProcessEnv): string | null;
  /** Whether it is the program's service, which runs its background sessions: no session, and ending it ends them all. */
  service(args: string): boolean;
  /** The session a launch left running. */
  find(left: LeftLaunch): LaunchFound;
  /** The background session whose shell has ENV, by ENV's word alone; null when it names none. */
  ownJob(env: NodeJS.ProcessEnv): OwnJob | null;
  /** Ends the background session ID (`ownJob`'s) by the service's own stop, under ENV. */
  stopJob(id: string, env: NodeJS.ProcessEnv): Stopped;
  /** The shell line that attaches a terminal, or null with nothing to attach to. */
  attachLine(record: RunnerRecord): string | null;
  /**
   * Why the program itself is out, by a one-off run that failed: logged out, its allowance or credits used
   * up, or not installed. SAID is the run's stderr; MISSING: its command wasn't found. Null: the run failed
   * for another reason, which another run may not.
   */
  outage(failed: { said: string; missing: boolean }): string | null;
  /** The command line of a one-off run. */
  oneShot(run: OneShot): string[];
}

/** A launch, resume or send an adapter refuses: its message is the one line said. */
export class Refusal extends Error {}

/** The deadline RISA_HEADLESS_WAIT (seconds, default 30) gives a launch to show its session, from now. */
export const waitDeadline = (): number => {
  const secs = Number(process.env.RISA_HEADLESS_WAIT ?? 30);
  return Date.now() + (Number.isFinite(secs) && secs >= 0 ? secs : 30) * 1000;
};
