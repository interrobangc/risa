// The ports of worktree copies (the services-3 PRD, _Ports_). This module owns the
// allocation file <main>/.loops/.services/ports.json, { "<service>": { "<worktree
// path>": port } }; nothing else reads or writes it.
//
// - portFor(main, { name, range }, worktree, { listening, stop }): the port recorded
//   for that service and worktree, else the lowest in range ([from, to], or the
//   record's worktreePorts) that is neither recorded nor listening, recorded. First it
//   reaps each recorded worktree path that no longer exists, calling stop(service,
//   worktree); a stop that throws keeps that record for the next try. No free port
//   throws naming the range. listening(port) defaults to a 200 ms TCP connect to
//   127.0.0.1.
// - release(main, worktree): drops every record for that worktree; returns
//   [{ service, port }].
// - copies(main): [{ service, worktree, port, gone }], gone when the worktree path no
//   longer exists.
//
// A missing or unreadable file reads as empty; writes are whole-file, through a temp
// file and a rename.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

/** How long the default listening probe waits for a connect, in ms. */
export const PROBE_MS = 200;

/** The allocation file of the main checkout MAIN. */
export const portsFile = (main: string): string => join(main, ".loops", ".services", "ports.json");

/** The file's object, keeping only well-formed records; {} when missing or unreadable. */
function read(main: string): Record<string, Record<string, number>> {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(portsFile(main), "utf8"));
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`service-ports: reading ${portsFile(main)} failed: ${message}`);
    return {};
  }
  const out: Record<string, Record<string, number>> = {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [service, byTree] of Object.entries(parsed)) {
    if (!byTree || typeof byTree !== "object" || Array.isArray(byTree)) continue;
    const kept: Record<string, number> = {};
    for (const [worktree, port] of Object.entries(byTree)) {
      if (Number.isInteger(port)) kept[worktree] = port;
    }
    if (Object.keys(kept).length) out[service] = kept;
  }
  return out;
}

/** Write DATA whole, through a temp file and a rename; empty services are dropped. */
function write(main: string, data: Record<string, Record<string, number>>): void {
  const file = portsFile(main);
  mkdirSync(join(main, ".loops", ".services"), { recursive: true });
  const kept = Object.fromEntries(Object.entries(data).filter(([, t]) => Object.keys(t).length));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(kept, null, 2)}\n`);
  renameSync(tmp, file);
}

/** The errors that say nothing listens at an address, or that this machine has no such address. */
const NOBODY = new Set(["ECONNREFUSED", "EADDRNOTAVAIL", "EAFNOSUPPORT", "ENETUNREACH", "EHOSTUNREACH"]);

/** Whether HOST:PORT accepts a TCP connect within PROBE_MS, or why that can't be told. */
export function probePort(port: number, host: string): Promise<"taken" | "free" | { failed: string }> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (answer: "taken" | "free" | { failed: string }) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(PROBE_MS, () => done({ failed: `no answer in ${PROBE_MS} ms` }));
    socket.once("connect", () => done("taken"));
    socket.once("error", (e: NodeJS.ErrnoException) =>
      done(NOBODY.has(e.code ?? "") ? "free" : { failed: e.message }),
    );
  });
}

/** Whether something accepts a TCP connect on 127.0.0.1:PORT; throws when that can't be told. */
export async function isListening(port: number, probe: typeof probePort = probePort): Promise<boolean> {
  const look = await probe(port, "127.0.0.1");
  if (typeof look === "object") throw new Error(`port ${port} couldn't be checked: ${look.failed}`);
  return look === "taken";
}

/**
 * The port of service SVC's copy in WORKTREE: the recorded one, else the lowest free in
 * its range, recorded. Rejects, recording no port, when one can't be checked.
 */
export async function portFor(
  main: string,
  svc: { name: string; range?: [number, number] | null; worktreePorts?: [number, number] | null },
  worktree: string,
  {
    listening = (port) => isListening(port),
    stop = () => {},
  }: {
    listening?: (port: number) => boolean | Promise<boolean>;
    stop?: (service: string, worktree: string) => unknown;
  } = {},
): Promise<number> {
  const range = svc.range ?? svc.worktreePorts;
  if (!Array.isArray(range) || range.length !== 2) {
    throw new Error(`${svc.name}: no worktreePorts range`);
  }
  const [from, to] = range;
  const data = read(main);
  for (const [service, byTree] of Object.entries(data)) {
    for (const tree of Object.keys(byTree)) {
      if (existsSync(tree)) continue;
      try {
        await stop(service, tree);
      } catch (e) {
        console.error(`service-ports: stopping ${service} of ${tree} failed: ${(e as Error).message}`);
        continue;
      }
      delete byTree[tree];
    }
  }
  const mine = (data[svc.name] ??= {});
  if (Number.isInteger(mine[worktree])) {
    write(main, data);
    return mine[worktree];
  }
  const taken = new Set(Object.values(data).flatMap((t) => Object.values(t)));
  for (let port = from; port <= to; port++) {
    if (taken.has(port) || (await listening(port))) continue;
    mine[worktree] = port;
    write(main, data);
    return port;
  }
  write(main, data);
  throw new Error(`${svc.name}: no free port in worktreePorts ${from}-${to}`);
}

/**
 * Drop every record for WORKTREE; the copies it held.
 */
export function release(main: string, worktree: string): { service: string; port: number }[] {
  const data = read(main);
  const freed: { service: string; port: number }[] = [];
  for (const [service, byTree] of Object.entries(data)) {
    if (!(worktree in byTree)) continue;
    freed.push({ service, port: byTree[worktree] });
    delete byTree[worktree];
  }
  if (freed.length) write(main, data);
  return freed;
}

/**
 * Every recorded copy.
 */
export function copies(main: string): { service: string; worktree: string; port: number; gone: boolean }[] {
  return Object.entries(read(main)).flatMap(([service, byTree]) =>
    Object.entries(byTree).map(([worktree, port]) => ({
      service,
      worktree,
      port,
      gone: !existsSync(worktree),
    })),
  );
}
