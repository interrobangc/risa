// A driver's control socket: one JSON line in, one out. `input` gives the thread a text, `stop` ends the session and
// `state` answers the driver's state; what each does is the driver's (driver.ts).
import { createConnection, createServer } from "node:net";

/** A stop's `pid` is the driver it is meant for: another, started since on the same socket, refuses it (RISA-5822). */
export type DriverRequest = { op: "input"; text: string } | { op: "stop"; pid?: number } | { op: "state" };

/** The parts of a control connection the driver uses. */
type Conn = {
  setEncoding(enc: string): unknown;
  on(event: string, fn: (chunk: string) => void): unknown;
  end(data: string, cb?: () => void): unknown;
};

/** Sends REQ to the driver listening on SOCKET; its answer. Rejects past MS or when nothing listens. */
export function driverRequest(socket: string, req: DriverRequest, ms = 10_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket);
    let buf = "";
    const timer = setTimeout(() => {
      conn.destroy();
      reject(new Error(`codex driver: no answer to ${req.op} on ${socket} in ${ms} ms`));
    }, ms);
    conn.setEncoding("utf8");
    conn.on("connect", () => conn.write(JSON.stringify(req) + "\n"));
    conn.on("data", (chunk: string) => {
      buf += chunk;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      conn.end();
      try {
        resolve(JSON.parse(buf.slice(0, i)));
      } catch (e) {
        reject(e as Error);
      }
    });
    conn.on("error", (e: Error) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/**
 * Whether something answers a connect on SOCKET (a live driver). A refused connect or no file is false; one that
 * neither connects nor fails in 2 s counts as an answer, so a doubt never takes a live driver's socket.
 */
export function answers(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const conn = createConnection(socket);
    const done = (live: boolean) => {
      clearTimeout(timer);
      conn.destroy();
      resolve(live);
    };
    const timer = setTimeout(() => done(true), 2_000);
    conn.on("connect", () => done(true));
    conn.on("error", () => done(false));
  });
}

/** An answer to a request, and what is done once it has been sent. */
export type Answer = { reply: object; after?: () => void };

/** Listens on SOCKET, each line answered by ANSWER; the server, once it listens. */
export async function serveControl(
  socket: string,
  answer: (line: string) => Promise<Answer>,
  log: (event: string, data?: Record<string, unknown>) => void,
): Promise<ReturnType<typeof createServer>> {
  const reply = async (conn: Conn, line: string) => {
    const { reply, after } = await answer(line);
    if (!after) return void conn.end(JSON.stringify(reply) + "\n");
    const timer = setTimeout(after, 1_000);
    conn.end(JSON.stringify(reply) + "\n", () => {
      clearTimeout(timer);
      after();
    });
  };
  const server = createServer((conn: Conn) => {
    conn.setEncoding("utf8");
    let buf = "";
    conn.on("data", (chunk: string) => {
      buf += chunk;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      void reply(conn, buf.slice(0, i));
      buf = "";
    });
    conn.on("error", (e: unknown) => log("control connection failed", { error: (e as Error).message }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  return server;
}
