// `risa preview` (preview.ts) on a stub launchctl and Tailscale program, its server the test's own on the loopback
// address: nothing here touches the real launchd or Tailscale.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { previewServer } from "../preview/server.ts";
import { PREVIEW_DAYS } from "../preview/store.ts";
import { stub } from "../test-support/autostart-fixture.ts";
import { servedAt, tailscaleStub } from "../test-support/tailscale-stub.ts";
import { inProcess } from "../test-support/in-process.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { preview } from "./preview.ts";

const HERE = "127.0.0.1";
/** @type {string} */ let root;
/** @type {any} */ let env;
/** @type {import("node:http").Server} */ let server;
let port = 0;
const stored = () => {
  const dir = join(root, ".risa", "previews");
  return existsSync(dir) ? readdirSync(dir) : [];
};
const run = (/** @type {string[]} */ argv, /** @type {any} */ over = {}) =>
  inProcess(() => preview(argv, { env, address: async () => HERE, port, waitMs: 0, ...over }), {
    env,
    cwd: root,
  });
const down = () =>
  new Promise((done) => {
    server.close(done);
    server.closeAllConnections();
  });
beforeEach(async () => {
  root = testTempDir("preview-command");
  const up = join(root, "up");
  stub(
    join(root, "bin"),
    "launchctl",
    `case $1 in bootstrap) touch "${up}";; bootout) rm -f "${up}";; print) [ -f "${up}" ];; esac`,
  );
  stub(join(root, "bin"), "node", "echo v24.9.0");
  stub(join(root, "bin"), "tailscale", "exit 1");
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [] }));
  mkdirSync(join(root, "mock"));
  writeFileSync(join(root, "mock/index.html"), "<h1>Loaves</h1>");
  writeFileSync(join(root, "mock/.env"), "TILL_KEY=1");
  env = childEnv({
    HOME: root,
    PATH: "/usr/bin:/bin",
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCHCTL: join(root, "bin/launchctl"),
    RISA_LAUNCH_AGENTS_DIR: join(root, "agents"),
    RISA_SERVICES_DIR: join(root, "services"),
    RISA_NODE_BIN: join(root, "bin/node"),
    RISA_TAILSCALE: join(root, "bin/tailscale"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  });
  server = previewServer({ env });
  await new Promise((done) => server.listen(0, HERE, () => done(null)));
  port = /** @type {any} */ (server.address()).port;
});
afterEach(down);

it("prints a folder's link first, which opens its page, then its days and what was left out", async () => {
  const r = await run(["mock"]);
  expect(r.status, r.stderr).toBe(0);
  const [link = "", ...rest] = r.stdout.split("\n");
  expect(await (await fetch(link)).text()).toContain("Loaves");
  expect(rest.join("\n")).toContain(`${PREVIEW_DAYS} days`);
  expect(rest.join("\n")).toContain(".env");
});

it("a file whose name is one of the command's words is shown by its path", async () => {
  writeFileSync(join(root, "off"), "a switch");
  const { stdout } = await run(["./off"]);
  expect(await (await fetch(stdout.split("\n")[0] ?? "")).text()).toBe("a switch");
});

it("fails with the reason and saves nothing: turned off, no Tailscale, not connected, no answer, nothing to show", async () => {
  /** @type {[string, () => Promise<any>][]} */
  const cases = [
    [
      "Tailscale isn't installed",
      () => run(["mock"], { env: { ...env, RISA_TAILSCALE: join(root, "none") } }),
    ],
    ["gave no address", () => run(["mock"], { address: async () => null })],
    ["no such file", () => run(["nowhere"])],
    ["preview.log", () => down().then(() => run(["mock"]))],
    ["risa preview on", () => run(["off"]).then(() => run(["mock"]))],
  ];
  for (const [why, act] of cases) {
    const r = await act();
    expect([r.status, r.stdout], why).toEqual([1, ""]);
    expect(r.stderr).toContain(why);
    expect(stored()).toEqual([]);
  }
});

it("a link goes by the https name where the server answers there, else by the address, saying why", async () => {
  const first = async (/** @type {any} */ over) => {
    const [link = "", ...rest] = (await run(["mock"], over)).stdout.split("\n");
    return { link, rest: rest.join("\n") };
  };
  const named = `http://localhost:${port}`;
  const over = await first({ https: async () => ({ base: named }) });
  expect(over.link.startsWith(`${named}/`)).toBe(true);
  expect(over.rest).not.toContain("plain http");
  for (const [https, why] of [
    [async () => ({ base: "http://127.0.0.1:1" }), "doesn't answer"],
    [async () => ({ why: "the oven is cold" }), "the oven is cold"],
    [() => Promise.reject(new Error("EACCES")), "EACCES"],
    [undefined, "isn't set"],
  ]) {
    const { link, rest } = await first({ https });
    expect((await fetch(link)).status).toBe(200);
    expect(rest).toContain(why);
  }
});

it("off removes its own serve line, and says how to by hand when it can't", async () => {
  const theirs = servedAt(443, "http://127.0.0.1:8787");
  const own = servedAt(8791, `http://127.0.0.1:${port}`);
  const serve = { TCP: { ...theirs.TCP, ...own.TCP }, Web: { ...theirs.Web, ...own.Web } };
  const tailscale = tailscaleStub(join(root, "bin"), { serve, refuses: "not now" });
  await run(["on"]);
  writeFileSync(join(root, ".risa/preview.https"), "8791\n");
  const refused = await run(["off"]);
  expect([refused.status, refused.stderr]).toEqual([
    1,
    expect.stringContaining("--https=8791 --set-path=/ off"),
  ]);
  tailscale.set({ refuses: "" });
  expect((await run(["off"])).status).toBe(0);
  expect(tailscale.read().serve).toEqual(theirs);
});

it("status exits 1 when the server should answer and doesn't, and 0 when it answers or is off", async () => {
  expect((await run(["status"])).status).toBe(1);
  expect((await run(["on"])).status).toBe(0);
  expect((await run(["status"])).status).toBe(0);
  await down();
  expect((await run(["status"])).status).toBe(1);
  await run(["off"]);
  expect((await run(["status"])).status).toBe(0);
  rmSync(join(root, ".risa/preview.off"));
  expect((await run(["status"])).status).toBe(1);
});
