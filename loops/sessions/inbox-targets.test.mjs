// The sessions the inbox sweep posts to (inbox-targets.ts), read from records in a throwaway checkout:
// which mailboxes each reads, whether it is live, and the post into its socket, one that moved
// included. Sessions are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backlogMailbox, ownMailbox, sessionMailbox } from "../messaging/door.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { inboxTargets } from "./inbox-targets.ts";

const SESSION = "prd-tarts";
/** This process's start, so a record naming its pid reads live. */
const STARTED = new Date(Date.now() - process.uptime() * 1000).toISOString();
const ENV = { RISA_MESSAGES_DIR: "" };
const MESSAGE = {
  id: "m1",
  from: { project: "bakery", machine: "beta", session: "backlog" },
  to: "sample",
  text: "the tarts are cooling",
  sentAt: STARTED,
};
const ended = () => /** @type {number} */ (runShort(process.execPath, ["-e", "0"]).pid);

/** A checkout with RECORDS, each live (this process) and taking posts unless it says otherwise. */
function checkout(/** @type {Record<string, object>} */ records) {
  const main = testTempDir("inbox-targets-");
  const dir = join(main, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  const write = (/** @type {string} */ name, /** @type {object} */ more) =>
    writeFileSync(
      join(dir, `${name}.json`),
      JSON.stringify({ kind: "prd", pid: process.pid, started: STARTED, inboxSocket: "/none.sock", ...more }),
    );
  for (const [name, more] of Object.entries(records)) write(name, more);
  const read = (/** @type {string} */ name) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
  const targets = (/** @type {Partial<Parameters<typeof inboxTargets>[0]>} */ more = {}) =>
    inboxTargets({ main, env: ENV, now: Date.now(), out: () => {}, ...more });
  return { main, write, read, targets };
}
/** What each target reads, by its name, each reading without its post. */
const readings = (/** @type {ReturnType<typeof inboxTargets>} */ targets) =>
  Object.fromEntries(targets.map((t) => [t.name, t.readings().map(({ post: _post, ...r }) => r)]));

describe("the mailboxes a session reads", () => {
  it("are the backlog's own folder, done once shown, and the project's, while no coordinator is live", () => {
    const c = checkout({ backlog: { kind: "backlog" } });
    const own = { dir: backlogMailbox(c.main), done: true };
    expect(readings(c.targets())).toEqual({ backlog: [own, { dir: ownMailbox(c.main, {}) }] });
    c.write("coordinator", { kind: "coordinator" });
    expect(readings(c.targets())).toEqual({
      backlog: [own],
      coordinator: [{ dir: ownMailbox(c.main, {}), held: true }],
    });
  });

  it("are any other's own folder, and none for a role's name on another kind", () => {
    const c = checkout({ "slice-tarts-2": { kind: "slice" }, coordinator: { kind: "prd" } });
    expect(readings(c.targets())).toEqual({
      "slice-tarts-2": [{ dir: sessionMailbox(c.main, "slice-tarts-2", {}) }],
      coordinator: [],
    });
  });
});

describe("a session that takes posts", () => {
  it("has a socket and hasn't ended, and is live while its process runs", () => {
    const { targets } = checkout({
      [SESSION]: {},
      "prd-buns": { pid: ended() },
      "prd-pies": { inboxSocket: undefined },
      "prd-scones": { ended: STARTED },
    });
    expect(targets().map((t) => [t.name, t.started, t.live()])).toEqual([
      ["prd-buns", STARTED, false],
      [SESSION, STARTED, true],
    ]);
  });

  it("is sent one line into its socket, naming the message", async () => {
    const sock = join(testTempDir("inbox-sock-"), "in.sock");
    /** @type {(text: string) => void} */ let said = () => {};
    const heard = new Promise((resolve) => (said = resolve));
    const server = createServer((c) => {
      let text = "";
      c.on("data", (d) => (text += d));
      c.on("end", () => said(text));
    });
    await new Promise((resolve) => server.listen(sock, () => resolve(undefined)));
    const [target] = checkout({ [SESSION]: { inboxSocket: sock } }).targets();
    expect(await target.readings()[0].post([MESSAGE])).toEqual({ ok: true });
    const lines = String(await heard).split("\n");
    server.close();
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).message.content).toContain(MESSAGE.text);
  });
});

describe("a session a daemon restart moved", () => {
  /** A headless session whose socket is named for a dead pid; the daemon (stood in for) runs it as this process. */
  function moved() {
    const socks = testTempDir("cc-socks-");
    const pid = ended();
    const old = join(socks, `${pid}.sock`);
    const now = join(socks, `${process.pid}.sock`);
    const record = { pid, headless: "true", bgId: "bg-tarts", inboxSocket: old };
    const c = checkout({ [SESSION]: record });
    const daemon = () => ({ state: "live", pid: process.pid });
    /** One post, by SOCKETS' answer to each socket, and the sockets it went to. */
    const posted = async (/** @type {(socket: string) => boolean} */ ok) => {
      const sockets = /** @type {string[]} */ ([]);
      const post = async (/** @type {string} */ socket) => {
        sockets.push(socket);
        return ok(socket) ? { ok: true } : { ok: false, reason: "ENOENT" };
      };
      const [target] = c.targets(/** @type {any} */ ({ post, daemon }));
      expect(target.live()).toBe(true);
      return { r: await target.readings()[0].post([MESSAGE]), sockets };
    };
    return { ...c, record, socks, old, now, posted };
  }

  it("is posted at the socket of the pid that runs it now, and its record takes that socket", async () => {
    const m = moved();
    writeFileSync(m.now, "");
    expect(await m.posted(() => true)).toEqual({ r: { ok: true }, sockets: [m.now] });
    expect(m.read(SESSION).inboxSocket).toBe(m.now);
  });

  it("is tried at the old socket first while its file is there", async () => {
    const m = moved();
    for (const f of [m.old, m.now]) writeFileSync(f, "");
    const { sockets } = await m.posted((socket) => socket === m.now);
    expect(sockets).toEqual([m.old, m.now]);
  });

  it("with no socket for that pid fails at the old one, its record as it was", async () => {
    const m = moved();
    expect(await m.posted(() => false)).toMatchObject({ r: { ok: false }, sockets: [m.old] });
    expect(m.read(SESSION).inboxSocket).toBe(m.old);
  });

  it("that recorded its socket itself meanwhile keeps its own", async () => {
    const m = moved();
    writeFileSync(m.now, "");
    const own = join(m.socks, "own.sock");
    await m.posted(() => {
      m.write(SESSION, { ...m.record, inboxSocket: own });
      return true;
    });
    expect(m.read(SESSION).inboxSocket).toBe(own);
  });
});
