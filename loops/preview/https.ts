// The previews on this machine's Tailscale HTTPS name (RISA-6293): one `tailscale serve` line, tailnet only, from a free
// port to the preview server on the loopback address. Its port is written in `~/.risa/preview.https` before the line is
// set: a line is Risa's own only where that file names its port and it leads to this server. No other is ever changed.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { machineHome } from "../config/machine.ts";
import {
  dropServeLine,
  dropServeWords,
  funnelled,
  portsNamed,
  serveConfig,
  servedLines,
  setServeLine,
  tailnetHttpsName,
} from "../config/tailnet.ts";

/** The ports tried, in order: not the server's own, which its plain links hold on the Tailscale address. */
export const HTTPS_PORTS = [8791, 8792, 8793, 8794, 8795, 8796, 8797, 8798, 8799];
const PROBE_MS = 1_000;

/** Where the previews are over https, or why they aren't. */
export type Https = { base: string } | { why: string };

const UNREAD = "what Tailscale serves on this machine couldn't be read";
const NO_NAME =
  "Tailscale gives this machine no HTTPS name (its tailnet's HTTPS certificates are off, or it isn't connected)";

const fileOf = (env: NodeJS.ProcessEnv) => join(machineHome(env), "preview.https");

/** The port Risa's line was set on, or null: none was. Throws when the file is there and can't be read. */
function ownPort(env: NodeJS.ProcessEnv): number | null {
  let text: string;
  try {
    text = readFileSync(fileOf(env), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return HTTPS_PORTS.find((p) => String(p) === text.trim()) ?? null;
}

const targetOf = (local: number) => `http://127.0.0.1:${local}`;

/** Whether CONFIG has the line from PORT to the server on LOCAL, under the machine's NAME where one is given. Pure. */
const hasLine = (config: unknown, port: number, local: number, name?: string) =>
  servedLines(config).some(
    ({ line, host }) => line === `https:${port} -> ${targetOf(local)}` && (!name || host === name),
  );

/** Whether nothing answers at ADDRESS:PORT: a serve line would take the port from a program that does. */
const isFree = (address: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host: address, port });
    const end = (free: boolean) => {
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(PROBE_MS, () => end(false));
    socket.once("connect", () => end(false));
    socket.once("error", (e: NodeJS.ErrnoException) => end(e.code === "ECONNREFUSED"));
  });

/** Where NAME and PORT put the previews, unless funnel has opened that port to the internet. Pure. */
function placeOf(config: unknown, name: string, port: number): Https {
  if (funnelled(config).some((f) => f.port === port))
    return { why: `funnel is on for port ${port}, which opens it to the internet: Risa gives no link by it` };
  return { base: `https://${name}:${port}` };
}

/** Where the previews of the server on LOCAL are over https now. Only asks. */
export async function httpsPlace(local: number, env: NodeJS.ProcessEnv = process.env): Promise<Https> {
  const port = ownPort(env);
  if (port === null) return { why: "its https line isn't set: ~/.risa/preview.log says why" };
  const [name, config] = await Promise.all([tailnetHttpsName(env), serveConfig(env)]);
  if (!name) return { why: NO_NAME };
  if (!config) return { why: UNREAD };
  if (!hasLine(config, port, local, name))
    return {
      why: `its https line on port ${port} is gone or under an old name: the server sets it again within the hour`,
    };
  return placeOf(config, name, port);
}

/** Makes sure of the line to the server on LOCAL, which must listen already. ADDRESS: this machine's on the tailnet. */
export async function ensureHttps(
  local: number,
  address: string,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<Https> {
  const name = await tailnetHttpsName(env);
  if (!name) return { why: NO_NAME };
  const before = await serveConfig(env);
  if (!before) return { why: UNREAD };
  const own = ownPort(env);
  if (own !== null && hasLine(before, own, local, name)) return placeOf(before, name, own);
  const taken = portsNamed(before);
  let port: number | null = null;
  // The port it had comes first, so that links given before open again.
  for (const p of own === null ? HTTPS_PORTS : [own, ...HTTPS_PORTS.filter((other) => other !== own)])
    if (!taken.has(p) && (await isFree(address, p))) {
      port = p;
      break;
    }
  if (port === null) return { why: `no port from ${HTTPS_PORTS[0]} to ${HTTPS_PORTS.at(-1)} is free` };
  if (signal?.aborted) return { why: "the server is stopping" };
  mkdirSync(machineHome(env), { recursive: true });
  // First the file: cut off between the two, `off` still finds the line.
  writeFileSync(fileOf(env), `${port}\n`);
  const set = await setServeLine(port, targetOf(local), env, signal);
  const after = await serveConfig(env);
  // What is served decides, not the exit: a command cut short may have set it.
  if (after && hasLine(after, port, local, name)) return placeOf(after, name, port);
  if (after) rmSync(fileOf(env), { force: true });
  return { why: `Tailscale didn't set the https line: ${set.err || UNREAD}` };
}

/** Removes Risa's own line to the server on LOCAL, and no other. */
export async function dropHttps(
  local: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ did: "removed" | "none" } | { why: string }> {
  const port = ownPort(env);
  if (port === null) return { did: "none" };
  const byHand = `the line on port ${port} may still be there: \`tailscale ${dropServeWords(port).join(" ")}\` removes it`;
  const before = await serveConfig(env);
  if (!before) return { why: `${UNREAD}; ${byHand}` };
  const had = hasLine(before, port, local);
  if (had) {
    const { err } = await dropServeLine(port, env);
    const after = await serveConfig(env);
    if (!after || hasLine(after, port, local)) return { why: `${err || UNREAD}; ${byHand}` };
  }
  rmSync(fileOf(env), { force: true });
  return { did: had ? "removed" : "none" };
}
