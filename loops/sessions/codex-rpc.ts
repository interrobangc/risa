// A client for `codex app-server`'s JSON-RPC (offload-codex-app-server-1): one JSON message per line on a
// spawned child's stdio. `initialize` then the `initialized` notification, requests matched to replies by id,
// notifications to subscribers, server requests (approvals) answered with a decline, and a clear error when the
// child exits. Shapes are read from `codex app-server generate-json-schema --experimental` (0.177.4); only the
// fields Risa uses are typed.

/** The parts of a spawned child the client uses (a node ChildProcess with piped stdio). */
export type CodexChild = any;

export type SandboxPolicy = { type: string; writableRoots?: string[]; networkAccess?: boolean };
export type UserInput = { type: "text"; text: string; text_elements?: unknown[] };

export interface ThreadStartParams {
  cwd?: string | null;
  model?: string | null;
  approvalPolicy?: string | null;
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
  cwd?: string | null;
  model?: string | null;
  approvalPolicy?: string | null;
  sandboxPolicy?: SandboxPolicy | null;
}
export interface TurnSteerParams {
  threadId: string;
  expectedTurnId: string;
  input: UserInput[];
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
export interface TurnCompletedNotification {
  threadId: string;
  turn: { id: string; status: string; error?: { message: string } | null };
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
  /** Subscribes FN to the notifications named METHOD; the returned function unsubscribes. */
  on<T = any>(method: string, fn: (params: T) => void): () => void;
  /** Ends the child (SIGTERM) and rejects what is pending. */
  close(): void;
  /** Resolves when the child has exited. */
  readonly exited: Promise<void>;
}

const DECLINE = { decision: "decline" };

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
    resolveExited();
  };
  stdin.on("error", () => {});

  const handle = (msg: any) => {
    if (msg === null || typeof msg !== "object") return;
    const hasId = msg.id !== undefined && msg.id !== null;
    if (hasId && typeof msg.method === "string") {
      // A server request (an approval): declined.
      write({ id: msg.id, result: DECLINE });
    } else if (hasId) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error)
        p.reject(new Error(`codex app-server: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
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
        // fallback: a line that isn't JSON (a log line on stdout) is not the protocol's
        continue;
      }
      handle(msg);
    }
  });
  child.on("error", (e: Error) => failAll(new Error(`codex app-server failed: ${e.message}`)));
  child.on("exit", (code: number | null, signal: string | null) =>
    failAll(new Error(`codex app-server exited (${signal ? `signal ${signal}` : `code ${code}`})`)),
  );
  if (child.exitCode !== null || child.signalCode !== null) failAll(new Error("codex app-server exited"));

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
