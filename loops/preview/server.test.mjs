// The preview server (server.ts) on the loopback address, over previews saved in a temp home.
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TAILNET_NAME, servedAt, tailscaleStub } from "../test-support/tailscale-stub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { HTTPS_PORTS, dropHttps, ensureHttps, httpsPlace } from "./https.ts";
import { answers, plainBase, previewLink, previewServer, runPreviewServer } from "./server.ts";
import { PREVIEW_DAYS, savePreview } from "./store.ts";

const HERE = "127.0.0.1";
/** @type {string} */ let root;
/** @type {any} */ let env;
/** @type {import("node:http").Server[]} */ const up = [];
beforeEach(() => {
  root = testTempDir("preview-server");
  env = { HOME: root };
});
afterEach(() => {
  for (const s of up.splice(0)) {
    s.close();
    s.closeAllConnections();
  }
});

const portOf = (/** @type {import("node:http").Server} */ s) => /** @type {any} */ (s.address()).port;
/** SERVER on a free port, and the port. */
async function listening(/** @type {import("node:http").Server} */ server) {
  up.push(server);
  await new Promise((done) => server.listen(0, HERE, () => done(null)));
  return portOf(server);
}
/** A preview of FILES (path: text), and what fetches its link at a path. */
async function shown(/** @type {Record<string, string>} */ files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, "mock", path)), { recursive: true });
    writeFileSync(join(root, "mock", path), text);
  }
  const { id } = savePreview(join(root, "mock"), env);
  const port = await listening(previewServer({ env, release: "0.9.0" }));
  const link = previewLink(plainBase(HERE, port), id, "");
  const get = (path = "", /** @type {RequestInit} */ init = {}) => fetch(new URL(path, link), init);
  return { id, port, link, get };
}
/** The status of PATH sent as it is, which fetch would tidy first. */
const raw = (/** @type {number} */ port, /** @type {string} */ path) =>
  new Promise((done, failed) =>
    request({ host: HERE, port, path }, (r) => {
      r.resume();
      done(r.statusCode);
    })
      .on("error", failed)
      .end(),
  );

describe("a preview's link", () => {
  it("opens a mock page, whose nested files load by relative links", async () => {
    const { get, link } = await shown({
      "index.html": '<link rel="stylesheet" href="css/site.css">',
      "css/site.css": "h1 {}",
      "two/index.html": "second",
    });
    const page = await get();
    expect([page.status, page.headers.get("content-type")]).toEqual([
      200,
      expect.stringContaining("text/html"),
    ]);
    const href = /href="([^"]+)"/.exec(await page.text())?.[1] ?? "";
    const css = await fetch(new URL(href, page.url));
    expect([css.headers.get("content-type"), await css.text()]).toEqual([
      expect.stringContaining("text/css"),
      "h1 {}",
    ]);
    // A folder's address without its slash would break the relative links in it.
    for (const at of [link.slice(0, -1), new URL("two", link)]) {
      const r = await fetch(at);
      expect([r.status, r.url.endsWith("/")]).toEqual([200, true]);
    }
  });

  it("gives a range of a video, and just those bytes", async () => {
    const { get } = await shown({ "oven.mp4": "0123456789" });
    const range = async (/** @type {string} */ r) => {
      const a = await get("oven.mp4", { headers: { Range: `bytes=${r}` } });
      return [a.status, a.headers.get("content-range"), await a.text()];
    };
    expect(await range("2-4")).toEqual([206, "bytes 2-4/10", "234"]);
    expect(await range("7-")).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await range("-2")).toEqual([206, "bytes 8-9/10", "89"]);
    expect(await range("8-99")).toEqual([206, "bytes 8-9/10", "89"]);
    expect((await range("10-")).slice(0, 2)).toEqual([416, "bytes */10"]);
    const whole = await get("oven.mp4");
    expect([whole.status, whole.headers.get("accept-ranges"), await whole.text()]).toEqual([
      200,
      "bytes",
      "0123456789",
    ]);
  });

  it("with no index shows each picture and video and links the rest, every name escaped", async () => {
    const odd = 'a <b> "loaf" (1).png';
    const { get } = await shown({ [odd]: "png", "oven.mp4": "mp4", "notes.txt": "hot", "more/two.png": "2" });
    const page = await get();
    const text = await page.text();
    expect(text).not.toContain("<b>");
    const at = [...text.matchAll(/(?:img|video) src="([^"]+)"|p><a href="([^"]+)"/g)].map(
      (m) => m[1] ?? m[2],
    );
    const got = await Promise.all(at.map(async (to) => (await fetch(new URL(to, page.url))).text()));
    expect(got).toEqual(expect.arrayContaining(["png", "mp4", "hot"]));
    expect(got).toHaveLength(4);
  });

  it("reaches nothing outside its preview, and nothing lists the previews", async () => {
    const { id, port, get } = await shown({ "index.html": "loaves" });
    writeFileSync(join(root, "till.txt"), "x");
    symlinkSync(join(root, "till.txt"), join(root, ".risa/previews", id, "till.txt"));
    for (const path of ["../../../till.txt", "%2e%2e/%2e%2e/till.txt", "..%2f..%2ftill.txt", "till.txt", "%"])
      expect(await raw(port, `/${id}/${path}`), path).toBe(404);
    for (const path of ["/", "//", `/${id}.part/`, "/previews/"])
      expect(await raw(port, path), path).toBe(404);
    const top = await fetch(`http://${HERE}:${port}/`);
    expect(await top.text()).not.toContain(id);
    const gone = await fetch(`http://${HERE}:${port}/20200101T000000-0123456789abcdef/`);
    expect([gone.status, await gone.text()]).toEqual([404, expect.stringContaining(`${PREVIEW_DAYS} days`)]);
    expect((await get("", { method: "POST" })).status).toBe(405);
    const head = await get("", { method: "HEAD" });
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, "6", ""]);
  });

  it("whose file can't be read says so, and the log hears of it once, without the link", async () => {
    const { id } = await shown({ "loaf.png": "png" });
    /** @type {string[]} */ const lines = [];
    const port = await listening(previewServer({ env, log: (l) => lines.push(l) }));
    chmodSync(join(root, ".risa/previews", id, "loaf.png"), 0);
    for (let n = 0; n < 2; n++) expect(await raw(port, `/${id}/loaf.png`)).toBe(500);
    expect(lines).toEqual([expect.stringContaining("EACCES")]);
    expect(lines.join()).not.toContain(id);
  });

  it("has no character at which a reader of links in text would stop", () => {
    const link = previewLink(plainBase("100.101.102.103"), "id", "a (1)'s*!.png");
    expect(link).toMatch(/^http:\/\/100\.101\.102\.103:8790\/id\/[\w.%-]+$/);
    expect(decodeURIComponent(new URL(link).pathname)).toBe("/id/a (1)'s*!.png");
  });
});

it("another program on the port, or none, is not this server", async () => {
  const other = await listening(createServer((_, res) => res.end("a bakery's own")));
  expect(await answers(plainBase(HERE, other))).toBe(false);
  const own = previewServer({ env });
  const port = await listening(own);
  expect(await answers(plainBase(HERE, port))).toBe(true);
  own.closeAllConnections();
  await new Promise((done) => own.close(done));
  expect(await answers(plainBase(HERE, port))).toBe(false);
});

describe("the running server", () => {
  /** It, given what ADDRESS answers now; the ports it has served on. */
  function running(
    /** @type {() => string | null} */ address,
    { port = 0, https = /** @type {any} */ (null) } = {},
  ) {
    const stop = new AbortController();
    /** @type {string[]} */ const lines = [];
    const done = runPreviewServer({
      env,
      signal: stop.signal,
      log: (l) => lines.push(l),
      address: async () => address(),
      port,
      retryMs: 10,
      checkMs: 10,
      https,
    });
    const ports = () => lines.flatMap((l) => /serving on .*:(\d+)$/.exec(l)?.[1] ?? []).map(Number);
    return { lines, ports, end: () => (stop.abort(), done) };
  }
  const soon = (/** @type {() => any} */ fn) => expect.poll(fn, { timeout: scaledWait(10_000) });

  it("waits for an address, moves when it changes, stays when it can't be read, and ends when told", async () => {
    /** @type {string | null} */ let now = null;
    const reads = vi.fn(() => now);
    const { lines, ports, end } = running(reads);
    await soon(() => reads.mock.calls.length).toBeGreaterThan(3);
    // Said once, however often it looks.
    expect(lines).toHaveLength(1);
    now = HERE;
    await soon(ports).toHaveLength(1);
    const [first = 0] = ports();
    expect(await answers(plainBase(HERE, first))).toBe(true);
    now = null;
    const before = reads.mock.calls.length;
    await soon(() => reads.mock.calls.length).toBeGreaterThan(before + 3);
    expect(await answers(plainBase(HERE, first))).toBe(true);
    now = "localhost";
    await soon(ports).toHaveLength(2);
    const [, second = 0] = ports();
    expect([await answers(plainBase("localhost", second)), await answers(plainBase(HERE, first))]).toEqual([
      true,
      false,
    ]);
    await end();
    expect(await answers(plainBase("localhost", second))).toBe(false);
  });

  it("waits for a port another program has, and takes it once free", async () => {
    const other = createServer((_, res) => res.end("a bakery's own"));
    const port = await listening(other);
    const { lines, end } = running(() => HERE, { port });
    await soon(() => lines.join()).toContain("EADDRINUSE");
    other.close();
    other.closeAllConnections();
    await soon(() => answers(plainBase(HERE, port))).toBe(true);
    await end();
  });

  it("listens on the loopback address for its https line, whose refusal leaves the plain links", async () => {
    for (const found of [{ why: "the oven is cold" }, { base: "http://127.0.0.1:1" }]) {
      /** @type {number[]} */ const locals = [];
      const { lines, ports, end } = running(() => "localhost", {
        https: async (/** @type {number} */ local) => {
          locals.push(local);
          return found;
        },
      });
      await soon(() => lines.length).toBe(2);
      expect(lines[1]).toContain(found.why ?? found.base);
      expect(await answers(plainBase(HERE, locals[0]))).toBe(true);
      expect(await answers(plainBase("localhost", ports()[0]))).toBe(true);
      await end();
      expect(await answers(plainBase(HERE, locals[0]))).toBe(false);
      // Asked once, not at each look at the address.
      expect(locals).toHaveLength(1);
    }
  });
});

describe("the https line", () => {
  const LOCAL = 8790;
  const [FIRST = 0] = HTTPS_PORTS;
  const TARGET = `http://127.0.0.1:${LOCAL}`;
  const at = (/** @type {number} */ port) => ({ base: `https://${TAILNET_NAME}:${port}` });
  /** @type {ReturnType<typeof tailscaleStub>} */ let tailscale;
  const ensure = () => ensureHttps(LOCAL, HERE, env);
  const place = () => httpsPlace(LOCAL, env);
  const drop = () => dropHttps(LOCAL, env);
  /** The ports tried that no program on this machine has: what a run finds free. */
  const freeFrom = async () => {
    const found = await ensure();
    if ("why" in found) throw new Error(found.why);
    await drop();
    tailscale.set({ changes: [] });
    return Number(new URL(found.base).port);
  };
  beforeEach(() => {
    tailscale = tailscaleStub(join(root, "bin"));
    env = childEnv({ HOME: root, PATH: "/usr/bin:/bin", RISA_TAILSCALE: tailscale.bin });
  });

  it("is set once, found by the command, and taken away alone", async () => {
    const theirs = servedAt(443, "http://127.0.0.1:8787");
    tailscale.set({ serve: theirs });
    expect(await place()).toHaveProperty("why");
    const found = await ensure();
    expect(found).toHaveProperty("base", expect.stringContaining(`https://${TAILNET_NAME}:`));
    expect([await ensure(), await place()]).toEqual([found, found]);
    expect(tailscale.read().changes).toHaveLength(1);
    expect(await drop()).toEqual({ did: "removed" });
    expect(tailscale.read().serve).toEqual(theirs);
    expect(await drop()).toEqual({ did: "none" });
  });

  it("takes no port another line, funnel or program has", async () => {
    const free = await freeFrom();
    const theirs = servedAt(free, "http://127.0.0.1:8932");
    for (const serve of [
      theirs,
      { Foreground: { one: theirs } },
      { TCP: { [free]: { TCPForward: "127.0.0.1:5432" } } },
      { AllowFunnel: { [`${TAILNET_NAME}:${free}`]: true } },
    ]) {
      tailscale.set({ serve });
      const found = await ensure();
      expect(found).not.toEqual(at(free));
      expect(await drop()).toEqual({ did: "removed" });
      expect(tailscale.read().serve).toMatchObject(serve);
    }
    tailscale.set({ serve: {} });
    const other = createServer((_, res) => res.end("a bakery's own"));
    up.push(other);
    await new Promise((done) => other.listen(free, HERE, () => done(null)));
    expect(await ensure()).not.toEqual(at(free));
  });

  it("isn't Risa's when it didn't set it, or it leads elsewhere now, so it stays", async () => {
    const same = servedAt(FIRST, TARGET);
    tailscale.set({ serve: same });
    expect([await place(), await drop()]).toEqual([{ why: expect.any(String) }, { did: "none" }]);
    const port = await freeFrom();
    await ensure();
    const moved = servedAt(port, "http://127.0.0.1:8932");
    tailscale.set({ serve: moved, changes: [] });
    expect(await place()).toHaveProperty("why");
    expect(await drop()).toEqual({ did: "none" });
    expect(tailscale.read()).toMatchObject({ serve: moved, changes: [] });
  });

  it("removed by hand is set again on the port it had, so old links open", async () => {
    const free = await freeFrom();
    tailscale.set({ serve: servedAt(free, "http://127.0.0.1:8932") });
    const found = await ensure();
    expect(found).not.toEqual(at(free));
    tailscale.set({ serve: {} });
    expect(await ensure()).toEqual(found);
  });

  it("under the machine's old name is no line: one is set under the new name", async () => {
    await ensure();
    const old = JSON.stringify(tailscale.read().serve).replaceAll(TAILNET_NAME, "stove.bakery-net.ts.net");
    tailscale.set({ serve: JSON.parse(old) });
    expect(await place()).toHaveProperty("why");
    const found = await ensure();
    expect(found).toHaveProperty("base", expect.stringContaining(TAILNET_NAME));
    expect(await place()).toEqual(found);
  });

  it("leaves another path on its port when it goes", async () => {
    const found = await ensure();
    const { port } = new URL(/** @type {any} */ (found).base);
    const { serve } = tailscale.read();
    const more = { "/till": { Proxy: "http://127.0.0.1:8932" } };
    serve.Web[`${TAILNET_NAME}:${port}`].Handlers = { "/": { Proxy: TARGET }, ...more };
    tailscale.set({ serve });
    expect(await drop()).toEqual({ did: "removed" });
    expect(tailscale.read().serve.Web[`${TAILNET_NAME}:${port}`].Handlers).toEqual(more);
  });

  it("gives no link with no certificates, a refusal, funnel on its port or nothing to read, and says why", async () => {
    tailscale.set({ certs: false });
    expect(await ensure()).toEqual({ why: expect.stringContaining("no HTTPS name") });
    tailscale.set({ certs: true, unread: true });
    expect(await ensure()).toEqual({ why: expect.stringContaining("couldn't be read") });
    expect(tailscale.read().changes).toEqual([]);
    tailscale.set({ unread: false, refuses: "access denied" });
    expect(await ensure()).toEqual({ why: expect.stringContaining("access denied") });
    expect(await drop()).toEqual({ did: "none" });
    tailscale.set({ refuses: "" });
    const { port } = new URL(/** @type {any} */ (await ensure()).base);
    const { serve } = tailscale.read();
    tailscale.set({ serve: { ...serve, AllowFunnel: { [`${TAILNET_NAME}:${port}`]: true } } });
    for (const found of [await ensure(), await place()])
      expect(found).toEqual({ why: expect.stringContaining("funnel") });
    // Not to be read: it may be there still, so the way to end it is said and the port is remembered.
    tailscale.set({ unread: true });
    expect(await drop()).toEqual({ why: expect.stringContaining(`--https=${port}`) });
    tailscale.set({ unread: false });
    expect(await drop()).toEqual({ did: "removed" });
  });
});
