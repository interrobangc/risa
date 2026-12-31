// This machine on the user's tailnet: the `tailscale` program here, the address and the HTTPS name it gives, and what
// it serves (`tailscale serve`). Two functions here change a setting, each one serve line: setServeLine and
// dropServeLine, for the preview server alone (preview/https.ts), which asks first whose the line is.
// Env: RISA_TAILSCALE, the program to run in place of the one found.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isIPv4 } from "node:net";
import { which } from "./unit-path.ts";

/** Where it is installed on a Mac: a unit's PATH may have neither. */
const FOLDERS = ["/usr/local/bin", "/opt/homebrew/bin"];
const TIMEOUT_MS = 5_000;
/** The same for a change of what it serves. */
const SET_MS = 20_000;

const executable = (file: string) => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    // fallback: not there, or not to be run
    return false;
  }
};

/** The `tailscale` program: ENV's own when it names one that runs, else the one found; null: none. */
export function tailscaleBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const own = env.RISA_TAILSCALE;
  if (own) return executable(own) ? own : null;
  return which("tailscale", [env.PATH ?? "", ...FOLDERS].join(":"));
}

/** Whether IP is one Tailscale gives: 100.64.0.0/10. Pure. */
function tailnetIp(ip: string): boolean {
  const [a, b = 0] = ip.split(".").map(Number);
  return isIPv4(ip) && a === 100 && b >= 64 && b < 128;
}

type Ran = { ok: boolean; out: string; err: string };

/** ARGS given to the `tailscale` program; not ok where there is none, it fails or it takes too long. Never throws. */
function tailscale(
  args: string[],
  env: NodeJS.ProcessEnv,
  { timeoutMs = TIMEOUT_MS, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Ran> {
  const bin = tailscaleBin(env);
  if (!bin) return Promise.resolve({ ok: false, out: "", err: "Tailscale isn't installed on this machine" });
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      { env, timeout: timeoutMs, killSignal: "SIGKILL", signal },
      (e: Error | null, out: string, err: string) =>
        resolve({ ok: !e, out, err: err.trim() || (e?.message ?? "") }),
    );
    // Nothing it asks is answered here.
    child.stdin?.end();
  });
}

/** This machine's address on the tailnet, or null where Tailscale isn't there, isn't connected or doesn't answer. */
export async function tailnetAddress(
  env: NodeJS.ProcessEnv = process.env,
  given: { timeoutMs?: number } = {},
): Promise<string | null> {
  const { ok, out } = await tailscale(["ip", "-4"], env, given);
  if (!ok) return null;
  return (
    out
      .split("\n")
      .map((l) => l.trim())
      .find(tailnetIp) ?? null
  );
}

const isObject = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** The JSON object in TEXT, `{}` for no text; null when it is neither. Pure. */
export function objectIn(text: string): Record<string, any> | null {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    // fallback: null is unknown, which the callers handle
    return null;
  }
}

/** This machine's name on the tailnet, where the tailnet gives it an HTTPS certificate; else null. */
export async function tailnetHttpsName(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const { ok, out } = await tailscale(["status", "--json", "--peers=false"], env);
  const json = ok ? objectIn(out) : null;
  const name = String(json?.Self?.DNSName ?? "").replace(/\.$/, "");
  return name && Array.isArray(json?.CertDomains) && json.CertDomains.includes(name) ? name : null;
}

/** What tailscale serves now (`tailscale serve status --json`); null when that can't be read. */
export async function serveConfig(env: NodeJS.ProcessEnv = process.env): Promise<Record<string, any> | null> {
  const { ok, out } = await tailscale(["serve", "status", "--json"], env);
  return ok ? objectIn(out) : null;
}

/** The port of a `host:port` key, or null. */
const portOf = (hostPort: string) => {
  const n = Number(hostPort.slice(hostPort.lastIndexOf(":") + 1));
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** The serve configs in JSON: the top one and each foreground run's. */
function configsOf(json: any): any[] {
  if (!isObject(json)) return [];
  const fg = isObject(json.Foreground) ? Object.values(json.Foreground).filter(isObject) : [];
  return [json, ...fg];
}

/**
 * What tailscale serves, as serve lines with their ports, from JSON (`tailscale serve
 * status --json`): `https:443 -> http://127.0.0.1:5175`, `tcp:5432 -> tcp://127.0.0.1:5432`. HOST: the machine's name
 * a web line is under, which stays the old one when the machine is renamed.
 */
export function servedLines(json: any): { line: string; port: number; host?: string }[] {
  const found: { line: string; port: number; host?: string }[] = [];
  for (const cfg of configsOf(json)) {
    const tcp = isObject(cfg.TCP) ? cfg.TCP : {};
    for (const [port, t] of Object.entries(tcp)) {
      if (!isObject(t) || typeof t.TCPForward !== "string") continue;
      const proto = t.TerminateTLS ? "tls-terminated-tcp" : "tcp";
      found.push({ line: `${proto}:${port} -> tcp://${t.TCPForward}`, port: Number(port) });
    }
    const web = isObject(cfg.Web) ? cfg.Web : {};
    for (const [hostPort, w] of Object.entries(web)) {
      const port = portOf(hostPort);
      if (port === null || !isObject(w) || !isObject(w.Handlers)) continue;
      const proto = tcp[String(port)]?.HTTPS ? "https" : "http";
      for (const [path, h] of Object.entries(w.Handlers)) {
        if (!isObject(h)) continue;
        const target =
          h.Proxy ?? h.Path ?? (typeof h.Text === "string" ? `text:${JSON.stringify(h.Text)}` : null);
        if (typeof target !== "string") continue;
        const at = path && path !== "/" ? path : "";
        found.push({
          line: `${proto}:${port}${at} -> ${target}`,
          port,
          host: hostPort.slice(0, hostPort.lastIndexOf(":")),
        });
      }
    }
  }
  return found;
}

/** Each `host:port` that funnel opens to the internet, from the same JSON. */
export const funnelled = (json: any): { hostPort: string; port: number }[] =>
  configsOf(json).flatMap((cfg) =>
    Object.entries(isObject(cfg.AllowFunnel) ? cfg.AllowFunnel : {}).flatMap(([hostPort, on]) => {
      const port = portOf(hostPort);
      return on === true && port !== null ? [{ hostPort, port }] : [];
    }),
  );

/** Every port the same JSON names at all, whether or not what is on it is understood here. */
export const portsNamed = (json: any): Set<number> =>
  new Set(
    configsOf(json).flatMap((cfg) =>
      [cfg.TCP, cfg.Web, cfg.AllowFunnel]
        .flatMap((of) => (isObject(of) ? Object.keys(of) : []))
        .flatMap((key) => portOf(key) ?? []),
    ),
  );

/** The words that end the HTTPS line on PORT, its root alone: with no path, `off` takes every path on the port. */
export const dropServeWords = (port: number) => ["serve", `--https=${port}`, "--set-path=/", "off"];

/** Serves TARGET at https on PORT, on the tailnet only. It takes the place of a line there: ask serveConfig first. */
export const setServeLine = (port: number, target: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) =>
  tailscale(["serve", "--bg", `--https=${port}`, target], env, { timeoutMs: SET_MS, signal });

/** Ends the HTTPS line on PORT, whoever set it: ask serveConfig first. */
export const dropServeLine = (port: number, env: NodeJS.ProcessEnv) =>
  tailscale(dropServeWords(port), env, { timeoutMs: SET_MS });
