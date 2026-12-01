// A service's tailscale serve lines against what tailscale serves now (the services
// PRD, _Serve lines_). Risa only reads: nothing here runs `tailscale serve` to set
// anything, and funnel is only ever warned of.
//
// - serveReport(svc, serveJson): pure. The warnings for SVC: `missing serve line
//   <line>`, `serve on :<port> differs: <found>`, `funnel is on for <host:port>`, or none.
//   A service with no serve lines warns only of funnel on its own port.
// - readServe(env, { boundMs }): `$RISA_TAILSCALE` (else `tailscale`) `serve status
//   --json`, bounded at 5 s. The parsed JSON; SERVE_MISSING when there is no binary;
//   null when unknown (a failure, a timeout, JSON that doesn't parse).
// - serveCheck(services, { env, read }): the warnings of each service, by name, and
//   whether tailscale was unknown; reads tailscale whenever a service is listed. With no
//   serve lines among them, a missing binary is quiet: no warnings and not unknown.
//
// A serve line uses tailscale's own form: `<proto>:<port>[<path>] -> <target>`, as in
// `https:443 -> http://127.0.0.1:5175` or `tcp:5432 -> tcp://127.0.0.1:5432`.
import { spawnSync } from "node:child_process";

/** The bound on the tailscale read, in ms. */
export const SERVE_BOUND_MS = 5000;

/** The line printed once when tailscale can't be read. */
export const SERVE_UNKNOWN = "serve: unknown (tailscale not readable)";

/** readServe's answer when there is no tailscale binary (spawn ENOENT). */
export const SERVE_MISSING = Symbol("tailscale missing");

const LINE = /^([a-z][a-z-]*):(\d+)(\/\S*)?\s*->\s*(\S+)$/i;

/**
 * A serve line in one form (single spaces, no `/` path), and its port; port null when
 * the line isn't in the serve-line form.
 * @param {string} line
 */
export function parseLine(line) {
  const text = line.trim().replace(/\s+/g, " ");
  const m = LINE.exec(text);
  if (!m) return { line: text, port: null };
  const path = m[3] && m[3] !== "/" ? m[3] : "";
  return { line: `${m[1].toLowerCase()}:${m[2]}${path} -> ${m[4]}`, port: Number(m[2]) };
}

/** The port of a `host:port` key, or null. */
const portOf = (/** @type {string} */ hostPort) => {
  const n = Number(hostPort.slice(hostPort.lastIndexOf(":") + 1));
  return Number.isInteger(n) && n > 0 ? n : null;
};

const isObject = (/** @type {unknown} */ v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The serve configs in JSON: the top one and each foreground session's.
 * @param {any} json
 */
function configsOf(json) {
  if (!isObject(json)) return [];
  const fg = isObject(json.Foreground) ? Object.values(json.Foreground).filter(isObject) : [];
  return [json, ...fg];
}

/**
 * What tailscale serves, as serve lines with their ports.
 * @param {any} json `tailscale serve status --json`
 * @returns {{ line: string, port: number }[]}
 */
export function servedLines(json) {
  /** @type {{ line: string, port: number }[]} */
  const found = [];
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
        found.push({ line: `${proto}:${port}${at} -> ${target}`, port });
      }
    }
  }
  return found;
}

/**
 * SVC's serve warnings against SERVEJSON (`tailscale serve status --json`): each
 * expected line missing (or another on its port), and funnel on for a port SVC serves
 * or listens on. [] with none.
 * @param {{ port: number, serve?: string[] }} svc
 * @param {any} serveJson
 * @returns {string[]}
 */
export function serveReport(svc, serveJson) {
  const found = servedLines(serveJson);
  const have = new Set(found.map((f) => f.line));
  const warnings = [];
  const ports = new Set([svc.port]);
  for (const raw of svc.serve ?? []) {
    const { line, port } = parseLine(raw);
    if (port !== null) ports.add(port);
    if (have.has(line)) continue;
    const other = port === null ? [] : found.filter((f) => f.port === port).map((f) => f.line);
    warnings.push(
      other.length ? `serve on :${port} differs: ${other.join("; ")}` : `missing serve line ${line}`,
    );
  }
  for (const cfg of configsOf(serveJson)) {
    const funnel = isObject(cfg.AllowFunnel) ? cfg.AllowFunnel : {};
    for (const [hostPort, on] of Object.entries(funnel)) {
      const port = portOf(hostPort);
      if (on === true && port !== null && ports.has(port)) warnings.push(`funnel is on for ${hostPort}`);
    }
  }
  return [...new Set(warnings)];
}

/**
 * What tailscale serves: `serve status --json` from `$RISA_TAILSCALE` (else
 * `tailscale`), bounded at BOUNDMS. SERVE_MISSING with no binary; null when unknown.
 * @param {NodeJS.ProcessEnv} [env] @param {{ boundMs?: number }} [opts]
 */
export function readServe(env = process.env, { boundMs = SERVE_BOUND_MS } = {}) {
  const r = spawnSync(env.RISA_TAILSCALE || "tailscale", ["serve", "status", "--json"], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: boundMs,
    killSignal: "SIGKILL",
  });
  if (/** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === "ENOENT") return SERVE_MISSING;
  if (r.error || r.signal || r.status !== 0) return null;
  const text = r.stdout.trim();
  // An empty serve config prints nothing, or `{}`: both mean nothing is served.
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The serve warnings of each of SERVICES, by name, and whether tailscale was unknown.
 * Reads tailscale (READ, default readServe) whenever one is listed. With no serve lines
 * among them, a missing binary (SERVE_MISSING) is no warnings and not unknown; a failed
 * read is unknown either way.
 * @param {{ name: string, port: number, serve?: string[] }[]} services
 * @param {{ env?: NodeJS.ProcessEnv, read?: (env: NodeJS.ProcessEnv) => any }} [opts]
 */
export function serveCheck(services, { env = process.env, read = readServe } = {}) {
  /** @type {Map<string, string[]>} */
  const warnings = new Map();
  if (!services.length) return { warnings, unknown: false };
  const json = read(env);
  if (json === SERVE_MISSING && !services.some((s) => s.serve?.length)) return { warnings, unknown: false };
  if (json === null || json === SERVE_MISSING) return { warnings, unknown: true };
  for (const svc of services) warnings.set(svc.name, serveReport(svc, json));
  return { warnings, unknown: false };
}
