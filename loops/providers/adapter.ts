// The one interface every agent program answers (PAGE.md): a program is one file in adapters/,
// `<id>.ts`, exporting `adapter`. What one program needs and another doesn't is a capability
// (`can`) or an argument the caller hands in, never a test of which program it is.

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
};

/** A row of a program's own list of its running sessions. */
export type AgentRow = {
  pid?: number;
  id?: string;
  sessionId?: string;
  name?: string;
  kind?: string;
  startedAt?: number;
  status?: string | null;
  waitingFor?: unknown;
  state?: string;
  cwd?: string;
};

/** The fields of a session's record an adapter reads. */
export type RunnerRecord = {
  cli?: unknown;
  pid?: number;
  bgId?: string;
  sessionId?: string;
  configDir?: string;
  /** The file its launch wrote for it, which a stop, a send and a resume read (the caller names it; never a record's field). */
  specFile?: string;
  /** The companion's command a resumed session gets (the caller names it; never a record's field). */
  companion?: string[];
  [key: string]: unknown;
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
      status?: string | null;
      waitingFor?: unknown;
      /** Its companion (PAGE.md) kept dying: the session goes on without it. */
      companion?: "gone";
    }
  | { state: "gone" }
  | { state: "unknown"; cause: string };

/** How a stop or a removal went: ok, or not with what the program said ("" when ok). */
export type Stopped = { ok: boolean; said: string };

/** `state`'s and `rows`' options: a read made before SINCE isn't used; PASS is the start of the pass over many records it serves. */
export type RowsOpts = {
  since?: number;
  pass?: number;
  /** Applied to a fresh read before it is kept. */
  filter?: (rows: unknown) => unknown;
  /** Stands in for the cached read (tests): the parsed output, or throws. */
  rows?: (env: NodeJS.ProcessEnv, since?: number, pass?: number) => unknown;
};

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
  launch(launch: Launch): Launched & Record<string, unknown>;
  /** A session that has ended, started again on its conversation with PROMPT. */
  resume(record: RunnerRecord, prompt: string, name?: string): Launched & Record<string, unknown>;
  /** TEXT into a running session; throws a Refusal when it takes none. */
  send(record: RunnerRecord, text: string, name?: string): void;
  stop(record: RunnerRecord): Stopped;
  /** Takes an ended session off the program's own list, its conversation kept. */
  remove(record: RunnerRecord): Stopped;
  state(record: RunnerRecord, opts?: RowsOpts): RunnerState;
  /** The program's own list of running sessions under an account's folder (throws when the read fails). */
  rows(configDir: string | undefined, opts?: RowsOpts): unknown;
  /** The shell line that attaches a terminal, or null with nothing to attach to. */
  attachLine(record: RunnerRecord): string | null;
  /** The command line of a one-off run. */
  oneShot(run: OneShot): string[];
}

/** A launch, resume or send an adapter refuses: its message is the one line said. */
export class Refusal extends Error {}
