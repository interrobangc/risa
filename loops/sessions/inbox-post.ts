// The inbox post (offload-last-hop-3): one line into a Claude session's messaging socket
// (CLAUDE_CODE_MESSAGING_SOCKET), so an idle session starts a turn on a message. Plain
// node:net Unix sockets, nothing OS-specific. It never throws and never retries: where it
// can't reach, its caller releases the claim (messaging's sweep tries again).
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { readConsoleKey, waitMessage } from "../messaging/door.ts";
import type { PostResult } from "../messaging/door.ts";
import { say } from "./hook-say.ts";
import { messagesNote, sessionNote } from "./inbox-note.ts";

const require = createRequire(import.meta.url);

/** The one line a session's socket takes for TEXT. Pure. */
export function inboxLine(text: string): string {
  return JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";
}

/** Writes TEXT as one line to SOCKET and closes; resolves whether it went, never throws. */
export function postToInbox(
  socket: string,
  text: string,
  { timeoutMs = 5000 }: { timeoutMs?: number } = {},
): Promise<PostResult> {
  return new Promise((resolve) => {
    let done = false;
    let written = false;
    const finish = (r: PostResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let conn: ReturnType<typeof createConnection>;
    const timer = setTimeout(() => {
      finish({ ok: false, reason: "timeout" });
      conn?.destroy();
    }, timeoutMs);
    try {
      conn = createConnection(socket);
    } catch (e: any) {
      finish({ ok: false, reason: String(e?.code ?? e?.message ?? e) });
      return;
    }
    conn.on("connect", () => {
      conn.write(inboxLine(text), (err?: Error | null) => {
        if (err) return;
        written = true;
        conn.end();
      });
    });
    conn.on("error", (e: any) => {
      finish({ ok: false, reason: String(e?.code ?? e?.message ?? e) });
      conn.destroy();
    });
    conn.on("close", () => {
      finish(written ? { ok: true } : { ok: false, reason: "closed" });
    });
    conn.resume();
  });
}

/** Which mailbox posted mail is from: a session's own, the project's, or the backlog's folder. */
export type MailBox = "session" | "project" | "backlog";

/**
 * Whether a message is a local wait's: messaging's waitMessage over MAIN's jobs. Loaded when
 * first used (only with mail waiting); a copy of the scripts without it, or a folder it can't read,
 * has none.
 */
export function localWaitOf(main: string, env: NodeJS.ProcessEnv): (m: any) => boolean {
  let read: Parameters<typeof waitMessage>[1];
  try {
    const jobs: typeof import("../jobs/door.ts") = require("../jobs/door.ts");
    read = (id) => jobs.readRecord({ env, main }, id, (e) => say(`the job record ${id} wasn't read`, e));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") say("a wait's messages aren't known", e);
    return () => false;
  }
  return (m: any) => {
    try {
      return waitMessage(m, read);
    } catch (e) {
      say(`whether ${m?.id} is a wait's isn't known`, e);
      return false;
    }
  };
}

/**
 * The hook's own note for MESSAGES, so the agent reads, replies and marks done as today: a
 * session's own mail in sessionNote, the project mailbox's and the backlog's folder's in
 * messagesNote (the backlog's said done already, as the sweep marks them). With MAIN, a local
 * wait's message is listed as one (localWaitOf).
 */
export function inboxText(
  messages: any[],
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
  { box = "session", main }: { box?: MailBox; main?: string } = {},
): string {
  const key = readConsoleKey(env);
  const isWait = main ? localWaitOf(main, env) : undefined;
  return box === "session"
    ? sessionNote(messages, 0, now, key, isWait)
    : messagesNote(messages, 0, now, key, isWait, box === "backlog");
}
