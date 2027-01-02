// A client for `codex app-server`'s JSON-RPC (offload-codex-app-server-1): one JSON message per line on a
// spawned child's stdio. `initialize` then the `initialized` notification, requests matched to replies by id,
// notifications to subscribers, server requests (approvals) answered with a decline, and a clear error when the
// child exits. Shapes are read from `codex app-server generate-json-schema --experimental` (0.177.4); only the
// fields Risa uses are typed.

type Listener = (...args: any[]) => void;

/** The parts of a spawned `codex app-server` the client uses: a node ChildProcess with piped stdin and stdout. */
export interface CodexChild {
  stdin: {
    write(chunk: string): unknown;
    on(event: string, fn: Listener): unknown;
    destroyed: boolean;
    writable: boolean;
  } | null;
  stdout: { setEncoding(enc: string): unknown; on(event: string, fn: Listener): unknown } | null;
  on(event: string, fn: Listener): unknown;
  kill(signal?: string): unknown;
  exitCode: number | null;
  signalCode: string | null;
}

export type SandboxPolicy = { type: string; writableRoots?: string[]; networkAccess?: boolean };
export type UserInput = { type: "text"; text: string; text_elements?: unknown[] };

export interface ThreadStartParams {
  cwd?: string | null;
  model?: string | null;
  approvalPolicy?: string | null;
  /** Who judges what the policy asks about: `auto_review` is Codex's own reviewer. */
  approvalsReviewer?: string | null;
  sandbox?: string | null;
  config?: Record<string, unknown> | null;
  developerInstructions?: string | null;
  baseInstructions?: string | null;
}
export interface ThreadResumeParams extends ThreadStartParams {
  threadId: string;
}
export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  /** Comes back as the `clientId` of the text's `userMessage` item, once it is in the thread. */
  clientUserMessageId?: string;
  cwd?: string | null;
  model?: string | null;
  approvalPolicy?: string | null;
  /** As ThreadStartParams'. */
  approvalsReviewer?: string | null;
  sandboxPolicy?: SandboxPolicy | null;
}
export interface TurnSteerParams {
  threadId: string;
  expectedTurnId: string;
  input: UserInput[];
  /** As TurnStartParams'. */
  clientUserMessageId?: string;
}
export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}
export interface TokenUsageBreakdown {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
}
/** Why a turn failed. codexErrorInfo: a word, or one key that names the failure and holds the HTTP status it had. */
export type TurnError = {
  message: string;
  codexErrorInfo?: string | Record<string, { httpStatusCode?: number | null } | null> | null;
};
export interface TurnCompletedNotification {
  threadId: string;
  turn: { id: string; status: string; error?: TurnError | null };
}
/** A thread item of `item/completed`: a user message carries its input parts, an agent message its text. */
export type ThreadItem =
  | {
      type: "userMessage";
      id: string;
      content: { type: string; text?: string }[];
      /** The `clientUserMessageId` its text was sent with; none: it had none. */
      clientId?: string | null;
    }
  | { type: "agentMessage"; id: string; text: string }
  | { type: string; id: string };
export interface ItemCompletedNotification {
  threadId: string;
  turnId: string;
  item: ThreadItem;
}
/** `item/agentMessage/delta` (experimental): the next piece of an agent message's text, by its item. */
export interface AgentMessageDeltaNotification {
  threadId: string;
  turnId: string;
  itemId: string;
  delta: string;
}
/** What `thread/start` and `thread/resume` answer; `model` is the one the thread runs on, Codex's own default too. */
export interface ThreadOpened {
  thread: { id: string };
  model?: string;
}
/** `thread/settings/updated`: the thread's settings changed, its model among them. */
export interface ThreadSettingsUpdatedNotification {
  threadId: string;
  threadSettings: { model?: string };
}
/** `model/rerouted`: Codex ran a turn on another model than the thread's. */
export interface ModelReroutedNotification {
  threadId: string;
  turnId: string;
  fromModel: string;
  toModel: string;
}
export interface ThreadTokenUsageUpdatedNotification {
  threadId: string;
  turnId: string;
  tokenUsage: { total: TokenUsageBreakdown; last: TokenUsageBreakdown; modelContextWindow?: number | null };
}
export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}
export interface RateLimitSnapshot {
  limitId?: string | null;
  limitName?: string | null;
  primary?: RateLimitWindow | null;
  secondary?: RateLimitWindow | null;
  planType?: string | null;
}
export interface AccountRateLimitsUpdatedNotification {
  rateLimits: RateLimitSnapshot;
}
export interface GetAccountRateLimitsResponse {
  rateLimits: RateLimitSnapshot;
  rateLimitsByLimitId?: Record<string, RateLimitSnapshot> | null;
}

export interface CodexRpc {
  /** Sends the request and resolves with its reply's result; rejects on an error reply or the child's exit. */
  request<T = any>(method: string, params?: unknown): Promise<T>;
  /** Sends a notification (no reply). */
  notify(method: string, params?: unknown): void;
  /** Subscribes FN to the notifications named METHOD, or the server requests, each declined by then (or to the client's own faults, `RPC_FAULT`); the returned
   * function unsubscribes. */
  on<T = any>(method: string, fn: (params: T) => void): () => void;
  /** Ends the child (SIGTERM) and rejects what is pending. */
  close(): void;
  /** Resolves when the child has exited. */
  readonly exited: Promise<void>;
}

/** The method `on` takes for the client's own faults (a stdout line that isn't JSON, a stdin error); its
 * params are an `RpcFault`. Every fault is also written to stderr. */
export const RPC_FAULT = "risa/rpcFault";
export interface RpcFault {
  message: string;
  line?: string;
}

/** A reply with neither a result nor an error. */
export class NoAnswer extends Error {}

/** App-server's own error reply: it took nothing. Any other failure of a request may have come after it did. */
export class RpcRefusal extends Error {}

/** The decline each approval kind takes (v2 items, v1 reviews, MCP elicitations); any other server request gets
 * an error reply, so app-server never waits on one. */
const DECLINES: Record<string, object> = {
  "item/commandExecution/requestApproval": { decision: "decline" },
  "item/fileChange/requestApproval": { decision: "decline" },
  execCommandApproval: { decision: "denied" },
  applyPatchApproval: { decision: "denied" },
  "mcpServer/elicitation/request": { action: "decline" },
  // PermissionsRequestApprovalResponse: `permissions` is required; an empty profile grants nothing.
  "item/permissions/requestApproval": { permissions: {} },
};

/** Speaks app-server's protocol over CHILD's stdio and completes the `initialize` handshake before returning. */
export async function connect(child: CodexChild, opts: { version?: string } = {}): Promise<CodexRpc> {
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (!stdin || !stdout) throw new Error("codex app-server: the child has no stdio pipes");
  let nextId = 1;
  let ended: Error | null = null;
  const pending = new Map<number | string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const subs = new Map<string, Set<(p: any) => void>>();
  let resolveExited: () => void = () => {};
  const exited = new Promise<void>((r) => (resolveExited = r));

  const write = (msg: object) => {
    if (ended || stdin.destroyed || !stdin.writable) return;
    stdin.write(JSON.stringify(msg) + "\n");
  };
  const failAll = (err: Error) => {
    if (!ended) ended = err;
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  const fault = (f: RpcFault) => {
    process.stderr.write(
      `codex-rpc: ${f.message}${f.line === undefined ? "" : `: ${f.line.slice(0, 500)}`}\n`,
    );
    for (const fn of subs.get(RPC_FAULT) ?? []) fn(f);
  };
  stdin.on("error", (e: Error) => {
    const err = new Error(`codex app-server stdin failed: ${e.message}`);
    fault({ message: err.message });
    failAll(err);
  });

  const handle = (msg: any) => {
    if (msg === null || typeof msg !== "object") return;
    const hasId = msg.id !== undefined && msg.id !== null;
    if (hasId && typeof msg.method === "string") {
      // A server request (an approval): declined.
      const decline = DECLINES[msg.method];
      write(
        decline
          ? { id: msg.id, result: decline }
          : { id: msg.id, error: { code: -32601, message: `risa declines ${msg.method}` } },
      );
      for (const fn of subs.get(msg.method) ?? []) fn(msg.params);
    } else if (hasId) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      const { error = null } = msg;
      const answered = msg.result !== undefined;
      if (answered && error === null) p.resolve(msg.result);
      else if (!answered && typeof error?.code === "number" && typeof error.message === "string")
        p.reject(new RpcRefusal(`codex app-server: ${error.message}`));
      // Neither an answer nor a refusal alone: the request may have been taken.
      else if (!answered && error === null)
        p.reject(new NoAnswer(`codex app-server: a reply that says nothing: ${JSON.stringify(msg)}`));
      else p.reject(new Error(`codex app-server: a garbled reply: ${JSON.stringify(msg).slice(0, 200)}`));
    } else if (typeof msg.method === "string") {
      for (const fn of subs.get(msg.method) ?? []) fn(msg.params);
    }
  };

  let buf = "";
  stdout.setEncoding("utf8");
  stdout.on("data", (chunk: string) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        // A line that isn't JSON is reported; a pending request whose id it names fails with it, unless the line
        // carries a "method" (a server request or notification is never a reply).
        fault({ message: "a stdout line that isn't JSON", line });
        const id = /"method"/.test(line) ? undefined : /"id"\s*:\s*(\d+)/.exec(line)?.[1];
        const p = id === undefined ? undefined : pending.get(Number(id));
        if (p) {
          pending.delete(Number(id));
          p.reject(
            new Error(`codex app-server: the reply to request ${id} isn't JSON: ${line.slice(0, 200)}`),
          );
        }
        continue;
      }
      handle(msg);
    }
  });
  // Replies written just before the exit can still sit in the pipe: pending requests fail once stdout has ended
  // (or a short grace has passed, should a grandchild hold it open).
  let stdoutEnded = false;
  let onStdoutEnd: (() => void) | null = null;
  stdout.on("end", () => {
    stdoutEnded = true;
    onStdoutEnd?.();
  });
  const exitedWith = (err: Error) => {
    const fail = () => {
      failAll(err);
      resolveExited();
    };
    if (stdoutEnded) return fail();
    const timer = setTimeout(fail, 500);
    onStdoutEnd = () => {
      clearTimeout(timer);
      fail();
    };
  };
  child.on("error", (e: Error) => exitedWith(new Error(`codex app-server failed: ${e.message}`)));
  child.on("exit", (code: number | null, signal: string | null) =>
    exitedWith(new Error(`codex app-server exited (${signal ? `signal ${signal}` : `code ${code}`})`)),
  );
  if (child.exitCode !== null || child.signalCode !== null)
    exitedWith(new Error(`codex app-server exited (code ${child.exitCode ?? child.signalCode})`));

  const rpc: CodexRpc = {
    request(method, params) {
      if (ended) return Promise.reject(ended);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        write({ id, method, params });
      });
    },
    notify(method, params) {
      write(params === undefined ? { method } : { method, params });
    },
    on(method, fn) {
      let set = subs.get(method);
      if (!set) subs.set(method, (set = new Set()));
      set.add(fn);
      return () => void set.delete(fn);
    },
    close() {
      try {
        child.kill("SIGTERM");
      } catch {
        // fallback: a child already gone needs no kill
      }
      failAll(new Error("codex app-server closed"));
    },
    exited,
  };
  await rpc.request("initialize", {
    clientInfo: { name: "risa", title: "Risa", version: opts.version ?? "0" },
    capabilities: { experimentalApi: true },
  });
  rpc.notify("initialized");
  return rpc;
}
