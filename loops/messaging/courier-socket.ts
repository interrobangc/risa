// The courier's own socket on this machine (realtime-chat-courier-1): how a session's hand asks for its mail,
// and how the console here sends and cancels. One JSON line in, one out, then it closes. Only this user can
// open it (mode 0600). The protocol is versioned, as a hand may run an older release than the courier.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { machineHome } from "../config/machine.ts";
import { SOCKET_PATH_MAX } from "../shared/socket-path.ts";

export const COURIER_V = 1;
/** The longest line taken, in bytes: a message's text, escaped, its fields, and four pictures of the largest size in base64. */
const MAX_LINE = 12 * 1024 * 1024;
/** How long a connection may stay without a whole line. */
const LINE_MS = 5_000;

/** The socket's path: `~/.risa/courier.sock`, or, where that is too long, a short one in the temp folder, by the home's hash. */
export function courierSocket(env: NodeJS.ProcessEnv = process.env): string {
  const path = join(machineHome(env), "courier.sock");
  if (Buffer.byteLength(path) <= SOCKET_PATH_MAX) return path;
  // The system's temp folder, never TMPDIR: a session has one of its own.
  const hash = createHash("sha256").update(path).digest("hex").slice(0, 16);
  return join("/tmp", `risa-courier-${process.getuid?.() ?? 0}-${hash}`, "s");
}

/** A session's ask for its mail. FOLDER is its records' folder, which names its project. */
export type HandAsk = {
  folder: string;
  name: string;
  launch: string;
  conversation: string;
  token: string;
  room: number;
};
/** The messages given and whose word they are, or why none is. */
export type HandAnswer =
  { messages: { id: string; text: string }[]; word: "user" | "claim" } | { refused: string };
export type CourierRequest =
  | ({ ask: "take" } & HandAsk)
  /** PICTURES: the base64 of each the envelope names, in its order. */
  | { ask: "send"; envelope: unknown; pictures?: unknown }
  | { ask: "cancel"; id: unknown; project: unknown; sentAt: unknown }
  | { ask: "lookup"; id: unknown };

/** No courier answers at the socket: it was never asked. */
export class NoCourier extends Error {
  name = "NoCourier";
}

type Socket = ReturnType<typeof createConnection>;

/** The first line of CONN's text, to TAKE; the rest is ignored. */
function firstLine(conn: Socket, take: (line: string) => void) {
  let text = "";
  let size = 0;
  conn.setEncoding("utf8");
  const read = (chunk: string) => {
    // Only what just came is looked through: a line with pictures comes in many pieces.
    const at = chunk.indexOf("\n");
    const end = at < 0 ? -1 : text.length + at;
    text += chunk;
    size += Buffer.byteLength(at < 0 ? chunk : chunk.slice(0, at));
    if (size > MAX_LINE) {
      conn.off("data", read);
      conn.destroy(new Error("the line is too long"));
      return;
    }
    if (end < 0) return;
    conn.off("data", read);
    conn.resume();
    take(text.slice(0, end));
  };
  conn.on("data", read);
}

/**
 * The courier's answer to REQUEST. Rejects with NoCourier when nothing listens, and with another error when the
 * answer didn't come within TIMEOUTMS or says the request failed: then what was asked may still have been done.
 */
export function askCourier(
  request: CourierRequest,
  { timeoutMs, env = process.env }: { timeoutMs: number; env?: NodeJS.ProcessEnv },
): Promise<any> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(courierSocket(env));
    let reached = false;
    const timer = setTimeout(
      () => conn.destroy(new Error(`the courier didn't answer in ${timeoutMs} ms`)),
      timeoutMs,
    );
    conn.on("connect", () => {
      reached = true;
      conn.write(`${JSON.stringify({ v: COURIER_V, ...request })}\n`);
    });
    conn.on("error", (e: NodeJS.ErrnoException) =>
      reject(reached || !["ENOENT", "ECONNREFUSED"].includes(e.code ?? "") ? e : new NoCourier(e.message)),
    );
    conn.on("close", () => {
      clearTimeout(timer);
      reject(new Error("the courier closed without an answer"));
    });
    firstLine(conn, (line) => {
      try {
        const answer = JSON.parse(line);
        if (answer?.ok === true) resolve(answer.result);
        else reject(new Error(String(answer?.error ?? "an answer that says nothing")));
      } catch (e) {
        reject(e);
      }
      conn.end();
    });
  });
}

/** The answer to LINE by ANSWER; a request of another version, or one that failed, is answered as such. */
async function answerTo(line: string, answer: (request: CourierRequest) => Promise<unknown>) {
  try {
    const { v, ...request } = JSON.parse(line);
    if (v !== COURIER_V)
      return { ok: false, error: `unknown version ${v}: this courier speaks ${COURIER_V}` };
    return { ok: true, result: await answer(request) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Listens at ENV's socket, answering each request by ANSWER. Called only under the courier's own lock: a
 * socket that stands there is then a dead courier's, and is removed. `close` stops new requests and waits for
 * those under way.
 */
export async function listenCourier(
  answer: (request: CourierRequest) => Promise<unknown>,
  { env = process.env, log }: { env?: NodeJS.ProcessEnv; log: (line: string) => void },
): Promise<{ close: () => Promise<void> }> {
  const path = courierSocket(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    unlinkSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const server = createServer((conn: Socket) => {
    conn.on("error", (e: Error) => log(`courier: a request was cut off: ${e.message}`));
    const late = setTimeout(() => conn.destroy(), LINE_MS);
    conn.on("close", () => clearTimeout(late));
    firstLine(conn, (line) => {
      clearTimeout(late);
      void answerTo(line, answer).then((a) => conn.end(`${JSON.stringify(a)}\n`));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  chmodSync(path, 0o600);
  return { close: () => new Promise((resolve) => server.close(() => resolve())) };
}
