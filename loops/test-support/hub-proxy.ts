// A TCP proxy before the test Postgres, in the test's own process: the hub a child reaches only through it is
// cut off and brought back (loops/store/outage-drill.test.mjs), or its connections counted
// (loops/dispatch/dispatch-tick-hub.test.mjs). The test must not block while a child calls: spawn it, never spawnSync.
import { connect, createServer } from "node:net";

type Socket = ReturnType<typeof connect>;

/** A proxy to TARGET's server: cut() closes every connection and refuses new ones; restore() accepts again; opened() counts the connections so far. */
export async function hubProxy(target: string) {
  const to = new URL(target);
  const sockets = new Set<Socket>();
  let count = 0;
  const server = createServer((client: Socket) => {
    count += 1;
    const upstream = connect(Number(to.port || 5432), to.hostname);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on("error", drop).on("close", drop);
    }
    client.pipe(upstream).pipe(client);
  });
  const listen = (port: number) =>
    new Promise<void>((done) => void server.listen(port, "127.0.0.1", () => done()));
  await listen(0);
  const { port } = server.address() as { port: number };
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String(port);
  const cut = () =>
    new Promise<void>((done) => {
      if (server.listening) server.close(() => done());
      else done();
      for (const s of sockets) s.destroy();
      sockets.clear();
    });
  return { url: url.toString(), opened: () => count, cut, restore: () => listen(port), close: cut };
}
