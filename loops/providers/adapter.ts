// The one interface every agent program answers (PAGE.md): a program is one file in adapters/,
// `<id>.ts`, exporting `adapter`. What one program needs and another doesn't is a capability
// (`can`) or an argument the caller hands in, never a test of which program it is.
import type { ProcTable, ProcessState } from "../shared/processes.ts";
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
};

/** What an adapter reads of a session: its record's fields, and what the caller adds to them. */
export type RunnerRecord = {
  /** The program's id; none is Claude's. */
  cli?: string;
  pid?: number;
  /** The program's own id for the session. */
  bgId?: string;
  sessionId?: string;
  /** The account's folder it was started under. */
  configDir?: string;
  /** Added by the caller, never a record's: the session's name, and the folder its launch kept its files in (`Launch.files`). */
  name?: string;
  files?: string;
  /** Added by the caller: the companion's command a resumed session gets. */
  companion?: string[];
};

/** A launch or a resume's answer: the record's fields the program knows. */
export type Launched = {
  pid: number;
  started: string;
  sessionId: string | undefined;
  bgId: string | undefined;
  configDir: string;
};

/** A session's state by its program: live under a pid, gone, or unknown (the read failed). */
export type RunnerState =
  | {
      state: "live";
      pid: number;
      /** That process's start (epoch ms), when the adapter looked for it. */
      startedMs?: number;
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
  /** The settings file the caller wrote for it, if any. */
  settingsFile: string;
  /** The accounts' folders it may run under. */
  homes: string[];
  table: ProcTable;
};

/** What became of it. live: FIELDS are its record's; unknown: something may run there, so nothing may be removed. */
export type LaunchFound =
  | { state: "live"; pid: number; fields: Record<string, unknown> }
  | { state: "none" }
  | { state: "unknown"; cause: string };

/** A background session of a program's service: its id there, and its process (null: not said, NaN: unreadable). */
export type OwnJob = { id: string; pid: number | null };

/** A launch, one shape for every program. */
export type Launch = {
  name: string;
  /** The name a person sees. */
  display: string;
  launchId: string;
  cwd: string;
  /** The whole environment it runs under. */
  env: NodeJS.ProcessEnv;
  /** The folder a program may keep the session's own files in. */
  files: string;
  prompt?: string;
  model?: string;
  effort?: string;
  /** What ending a turn means for this run, told to a program that has to be told. */
  turnLine?: string;
  /** Folders it may write beside CWD, for a program with a sandbox. */
  writable?: string[];
  /**
   * TEMPORARY, until the launch is rebuilt (RISA-4804, Part 7): what the caller still builds for
   * the one program it launches, which that program's adapter names.
   */
  built?: unknown;
};

/** A run of one prompt that ends with its answer. */
export type OneShot = {
  prompt: string;
  cwd: string;
  model?: string;
  effort?: string;
  /** What ending its turn means, told to a program that has to be told. */
  turnLine: string;
  sandbox: "read-only" | "workspace-write";
  /** The file its last message goes to, where the program writes one; else the answer is its stdout. */
  lastMessage: string;
  /** The agents it may run as, by name, and the one it is. */
  agents?: Record<string, unknown>;
  agent?: string;
  permissionMode: string;
  /** The hook script its hooks run. */
  hook: string;
  /** The shell script a hook runs that one through, for a program that is given its hooks. */
  hookLink: string;
  /** Risa's own folders, and the caller's, that a workspace-write run may write beside CWD. */
  homeFolders?: string[];
  writable?: string[];
  env?: NodeJS.ProcessEnv;
};

export interface Adapter {
  /** The program's id: its file's name, and a record's `cli`. */
  readonly id: string;
  readonly can: Capabilities;
  /** What it wrote of its sessions, and where (transcripts.ts). */
  readonly wrote: Written;
  /** Its accounts: their logins and plans (login.ts). */
  readonly account: AccountFacts;
  launch(launch: Launch): Launched & Record<string, unknown>;
  /** A session that has ended, started again on its conversation with PROMPT. */
  resume(record: RunnerRecord, prompt: string): Launched & Record<string, unknown>;
  /** TEXT into a running session; throws a Refusal when it takes none. */
  send(record: RunnerRecord, text: string): void;
  stop(record: RunnerRecord): Stopped;
  /** Takes an ended session off the program's own list, its conversation kept. */
  remove(record: RunnerRecord): Stopped;
  /** Whether the program runs the record's session now, and under which process. */
  state(record: RunnerRecord, opts?: StateOpts): RunnerState;
  /** Whether a process's command line (ps's) is the program's. */
  ours(args: string, ask?: ProcessAsk): boolean;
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
  /** The command line of a one-off run. */
  oneShot(run: OneShot): string[];
}

/** A launch, resume or send an adapter refuses: its message is the one line said. */
export class Refusal extends Error {}
