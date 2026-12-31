// The preview server (preview-server, RISA-6280): read only, on this machine's Tailscale address, so that only the
// user's own devices reach it, and on the loopback address, where its https line on the tailnet leads (https.ts). It
// shows one preview by its link and never lists them.
//
//   /-/health          `risa-preview <release>`: how the command knows that it is this server
//   /<id>/<path>       a file of a preview; a folder's index.html, else a page made of what is in it
import { open, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { tailnetAddress } from "../config/tailnet.ts";
import { releaseOf } from "../shared/this-release.ts";
import { type Https, ensureHttps } from "./https.ts";
import { PREVIEW_DAYS, isPreviewId, previewFile } from "./store.ts";

/** What is used here of Node's own http types, which this repo has none of. */
type Request = { method?: string; url?: string; headers: { range?: string } };
type Response = {
  req: Request;
  headersSent: boolean;
  setHeader(name: string, value: string): void;
  writeHead(status: number, headers: Record<string, string | number>): void;
  end(body?: string): void;
  destroy(): void;
};
type Server = {
  listen(port: number, address: string, done: () => void): void;
  address(): { port: number };
  once(event: "error", fn: (e: Error) => void): void;
  off(event: "error", fn: (e: Error) => void): void;
  close(done: () => void): void;
  closeAllConnections(): void;
};
type Entry = { name: string; isDirectory(): boolean; isFile(): boolean };

/** One port on every machine, so that a link stays the same after a restart. */
export const PREVIEW_PORT = 8790;
const HEALTH = "/-/health";
const NAME = "risa-preview";
/** How long until it tries again to listen, and until it asks whether the address changed. */
const RETRY_MS = 30_000;
const CHECK_MS = 60_000;
const ANSWER_MS = 2_000;
/** How long until it makes sure of the https line again: refused, or removed since. */
const HTTPS_CHECK_MS = 3_600_000;
/** How long the first answer over https may take: Tailscale fetches the name's certificate then. */
const FIRST_MS = 60_000;
const LOOPBACK = "127.0.0.1";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  woff: "font/woff",
  woff2: "font/woff2",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
};
/** Other endings of the same types. */
const SAME: Record<string, string> = { htm: "html", mjs: "js", jpeg: "jpg" };

/** The type NAME's ending says. Pure. */
function typeOf(name: string): string {
  const ext = extname(name).slice(1).toLowerCase();
  return TYPES[SAME[ext] ?? ext] ?? "application/octet-stream";
}

/** S as one part of a link: brackets and quotes too, as a reader of links in text stops at one. Pure. */
const part = (s: string) =>
  encodeURIComponent(s).replace(/[()'*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Where the server is over plain http. Pure. */
export const plainBase = (address: string, port = PREVIEW_PORT) => `http://${address}:${port}`;

/** The link to PATH (nothing: the whole) of the preview ID, on the server at BASE. Pure. */
export const previewLink = (base: string, id: string, path: string) =>
  `${base}/${id}/${path.split("/").map(part).join("/")}`;

const html = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The page of a folder with no index.html: its pictures and videos shown, all else a link. Pure. */
function folderPage(entries: { name: string; folder: boolean }[]): string {
  const items = entries.map(({ name, folder }) => {
    const to = `./${part(name)}${folder ? "/" : ""}`;
    const label = html(folder ? `${name}/` : name);
    const type = folder ? "" : typeOf(name);
    if (type.startsWith("image/"))
      return `<figure><a href="${to}"><img src="${to}" alt="${label}"></a><figcaption>${label}</figcaption></figure>`;
    if (type.startsWith("video/"))
      return `<figure><video src="${to}" controls playsinline preload="metadata"></video><figcaption>${label}</figcaption></figure>`;
    return `<p><a href="${to}">${label}</a></p>`;
  });
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Preview</title>
<style>
body { margin: 1rem; font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
figure { margin: 0 0 2rem }
img, video { max-width: 100%; height: auto }
</style>
${items.join("\n")}
</html>
`;
}

/** The one range HEADER asks of SIZE bytes: null for the whole (none asked, or not one plain range), "none" for one outside. Pure. */
function rangeOf(header: string | undefined, size: number): { start: number; end: number } | "none" | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < start) return null;
  return start < size ? { start, end } : "none";
}

function say(res: Response, status: number, body: string, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  });
  res.end(res.req.method === "HEAD" ? undefined : body);
}

/** The parts of a request's path, decoded, or null when it isn't one. Pure. */
function partsOf(path: string): string[] | null {
  if (!path.startsWith("/")) return null;
  try {
    return path.slice(1).split("/").map(decodeURIComponent);
  } catch {
    // fallback: a % that encodes nothing
    return null;
  }
}

async function answer(req: Request, res: Response, env: NodeJS.ProcessEnv, release: string) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.method !== "GET" && req.method !== "HEAD")
    return say(res, 405, "Only reading is possible here.\n", { Allow: "GET, HEAD" });
  const [path = ""] = (req.url ?? "").split("?");
  if (path === HEALTH) return say(res, 200, `${NAME} ${release}\n`);
  const [id = "", ...rest] = partsOf(path) ?? [];
  const nothing = () => say(res, 404, "Nothing is here.\n");
  if (!isPreviewId(id)) return nothing();
  if (!previewFile(id, [], env))
    return say(res, 404, `This preview is gone: previews are kept ${PREVIEW_DAYS} days.\n`);
  // A folder's address ends in a slash, so that its pages' relative links work.
  const slash = rest.at(-1) === "";
  const segments = slash ? rest.slice(0, -1) : rest;
  const at = previewFile(id, segments, env);
  if (!at) return nothing();
  let file = await open(at);
  try {
    let name = at;
    if ((await file.stat()).isDirectory()) {
      if (!slash) return say(res, 301, "", { Location: `/${[id, ...segments].map(part).join("/")}/` });
      const index = previewFile(id, [...segments, "index.html"], env);
      if (!index) {
        const entries = ((await readdir(at, { withFileTypes: true })) as Entry[])
          .filter((e) => e.isDirectory() || e.isFile())
          .map((e) => ({ name: e.name, folder: e.isDirectory() }))
          .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
        return say(res, 200, folderPage(entries), { "Content-Type": TYPES.html ?? "" });
      }
      await file.close();
      file = await open(index);
      name = index;
    } else if (slash) return nothing();
    const stat = await file.stat();
    if (!stat.isFile()) return nothing();
    const range = rangeOf(req.headers.range, stat.size);
    if (range === "none")
      return say(res, 416, "No such part of the file.\n", { "Content-Range": `bytes */${stat.size}` });
    const { start, end } = range ?? { start: 0, end: stat.size - 1 };
    res.writeHead(range ? 206 : 200, {
      "Content-Type": typeOf(name),
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${stat.size}` } : {}),
    });
    if (req.method === "HEAD" || end < start) return void res.end();
    await pipeline(file.createReadStream({ start, end, autoClose: false }), res);
  } finally {
    await file.close();
  }
}

type Given = { env?: NodeJS.ProcessEnv; release?: string | null; log?: (line: string) => void };

/** What a read ends in when its reader leaves: no fault. */
const LEFT = ["ERR_STREAM_PREMATURE_CLOSE", "ECONNRESET", "EPIPE"];

/** The server, for its caller to bind. LOG hears of each kind of failed read once, never of the request. */
export function previewServer({
  env = process.env,
  release = releaseOf(),
  log = () => {},
}: Given = {}): Server {
  const told = new Set(LEFT);
  return createServer((req: Request, res: Response) => {
    answer(req, res, env, release ?? "unknown").catch((e) => {
      const code = String(e?.code ?? e?.name);
      if (!told.has(code)) log(`a preview couldn't be read: ${code}`);
      told.add(code);
      if (res.headersSent) res.destroy();
      else say(res, 500, "This couldn't be read.\n");
    });
  });
}

/** Whether this server answers at BASE. */
export async function answers(
  base: string,
  { timeoutMs = ANSWER_MS, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<boolean> {
  try {
    const limit = AbortSignal.timeout(timeoutMs);
    const r = await fetch(`${base}${HEALTH}`, { signal: signal ? AbortSignal.any([signal, limit]) : limit });
    return r.ok && (await r.text()).startsWith(`${NAME} `);
  } catch {
    // fallback: nothing listens there, or it doesn't speak HTTP
    return false;
  }
}

const listen = (server: Server, port: number, address: string) =>
  new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => {
      server.off("error", reject);
      resolve();
    });
  });

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

/**
 * Serves on this machine's Tailscale address until SIGNAL: waits while there is none or the port is taken, and moves
 * when it changes. On the loopback address too, for the https line, which it makes sure of as it starts or moves and
 * each hour: with none, the plain links still open. ADDRESS: how the address is
 * read; HTTPS: what makes sure of the line, null for none. Logs what changed, never a request.
 */
export async function runPreviewServer({
  env = process.env,
  release,
  signal,
  log,
  address = () => tailnetAddress(env),
  port = PREVIEW_PORT,
  retryMs = RETRY_MS,
  checkMs = CHECK_MS,
  https = (local, at, stop) => ensureHttps(local, at, env, stop),
}: Given & {
  signal: AbortSignal;
  log: (line: string) => void;
  address?: () => Promise<string | null>;
  port?: number;
  retryMs?: number;
  checkMs?: number;
  https?: ((local: number, address: string, signal: AbortSignal) => Promise<Https>) | null;
}): Promise<void> {
  let up = null as { server: Server; address: string } | null;
  let local = null as Server | null;
  /** When the https line is next made sure of. */
  let httpsAt = 0;
  let last = "";
  let lastHttps = "";
  const tell = (line: string) => {
    if (line !== last) log((last = line));
  };
  const tellHttps = (line: string) => {
    if (line !== lastHttps) log((lastHttps = line));
  };
  /** The loopback server up, and the https line set to it. */
  const overHttps = async (at: string, ensure: NonNullable<typeof https>) => {
    httpsAt = Date.now() + HTTPS_CHECK_MS;
    try {
      if (!local) {
        const server = previewServer({ env, release, log });
        await listen(server, port, LOOPBACK);
        local = server;
      }
      const found = await ensure(local.address().port, at, signal);
      if (signal.aborted) return;
      if ("why" in found) return tellHttps(`links go by the address, not https: ${found.why}`);
      const ready = await answers(found.base, { timeoutMs: FIRST_MS, signal });
      if (!signal.aborted)
        tellHttps(`${ready ? "serving on" : "set, but doesn't answer yet:"} ${found.base}`);
    } catch (e) {
      tellHttps(`links go by the address, not https: ${e instanceof Error ? e.message : e}`);
    }
  };
  while (!signal.aborted) {
    const now = await address();
    if (signal.aborted) break;
    if (now && now !== up?.address) {
      if (up) await close(up.server);
      up = null;
      const server = previewServer({ env, release, log });
      try {
        await listen(server, port, now);
        up = { server, address: now };
        httpsAt = 0;
        tell(`serving on http://${now}:${server.address().port}`);
      } catch (e) {
        tell(`can't listen on ${now}:${port}, trying again: ${e instanceof Error ? e.message : e}`);
      }
    } else if (!now && !up) tell("no Tailscale address on this machine yet, waiting for one");
    if (up && https && Date.now() >= httpsAt) await overHttps(up.address, https);
    await sleep(up ? checkMs : retryMs, undefined, { signal }).catch(() => {});
  }
  if (up) await close(up.server);
  if (local) await close(local);
}
