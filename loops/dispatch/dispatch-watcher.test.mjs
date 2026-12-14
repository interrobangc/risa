// The dispatcher keeps the message watcher alive: the pure action, and a tick in this
// process with a stand-in home and a fake watcher (nothing real is started). All
// projects and machines are fictional.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WATCH_INBOX, WATCH_LOCK, realWatcher, watcherAction } from "../dispatch.mjs";
import { SESSION_KEEP_MS, awayTake } from "../asks/message-pickup.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";
import { env, loops, main, root, scripts, useDispatchRepo } from "./dispatch-fixture.mjs";

describe("watcherAction", () => {
  it("starts one when the home is held and none is live, stops a live one when it isn't", () => {
    expect(watcherAction({ holds: true, alive: false })).toBe("start");
    expect(watcherAction({ holds: true, alive: true })).toBe("none");
    expect(watcherAction({ holds: false, alive: true })).toBe("stop");
    expect(watcherAction({ holds: false, alive: false })).toBe("none");
  });

  it("restarts a live one whose inbox store changed, and only a live one", () => {
    expect(watcherAction({ holds: true, alive: true, changed: true })).toBe("restart");
    expect(watcherAction({ holds: true, alive: false, changed: true })).toBe("start");
    expect(watcherAction({ holds: false, alive: true, changed: true })).toBe("stop");
  });
});

describe("realWatcher", () => {
  it("logs a watcher that couldn't start, never dropping it (RISA-3460)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const gone = join(tempDir("dispatch-watcher-"), "no-such-main-folder");
      realWatcher.spawn(gone, { ...process.env });
      await vi.waitFor(() => expect(err.mock.calls.some((c) => String(c[0]).includes(gone))).toBe(true));
    } finally {
      err.mockRestore();
    }
  });
});

describe("the tick keeps the watcher alive", () => {
  useDispatchRepo();

  /** A stand-in home.mjs: AWAY names the project's home elsewhere, UNKNOWN leaves it unknown. */
  const homeOf = ({ away = false, unknown = false } = {}) => ({
    homeTick: () => ({
      name: "fictional",
      me: "mac-a",
      away: away ? { fictional: "mac-b" } : {},
      unknown: unknown ? ["fictional"] : [],
      lines: [],
      blocked: away || unknown ? "fictional's home isn't here" : null,
      inboxWhy: null,
      state: {},
    }),
  });

  /** The project's config: the fixture's with INBOX as its `inbox` group (null: none); its path. */
  const configWith = (/** @type {Record<string, string> | null} */ inbox) => {
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    if (inbox) raw.inbox = inbox;
    else delete raw.inbox;
    const path = join(root, "watcher-risa.json");
    writeFileSync(path, `${JSON.stringify(raw, null, 2)}\n`);
    return path;
  };
  const STORE = { repo: "git@example.test:fictional/inbox.git", file: "fictional.md" };

  /** @type {{ spawned: string[], modes: string[], killed: number[],
   *   spawn: (m: string, e: NodeJS.ProcessEnv, o?: { away?: boolean }) => number, kill: (pid: number) => void }} */
  let watcher;
  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;

  beforeEach(() => {
    watcher = {
      spawned: [],
      modes: [],
      killed: [],
      spawn: (m, _e, o) => (watcher.spawned.push(m), watcher.modes.push(o?.away ? "away" : "home"), 4242),
      kill: (pid) => void watcher.killed.push(pid),
    };
    rmSync(join(loops, WATCH_LOCK), { force: true });
    rmSync(join(loops, WATCH_INBOX), { force: true });
    saved = { ...process.env };
    Object.assign(process.env, env, { RISA_CONFIG: configWith(STORE) });
    cwd = process.cwd();
    process.chdir(main);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    child?.kill("SIGKILL");
    child = null;
    rmSync(join(loops, WATCH_LOCK), { force: true });
    rmSync(join(loops, WATCH_INBOX), { force: true });
  });

  /** A live holder of the lock: a sleeping process, its command line ending in ARGS (a watcher's). */
  const liveWatcher = (args = ["/fictional/loops/message-pickup.ts", "watch", "--main", main]) => {
    child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", ...args], { stdio: "ignore" });
    mkdirSync(loops, { recursive: true });
    writeFileSync(join(loops, WATCH_LOCK), `${child.pid}\n`);
    return /** @type {number} */ (child.pid);
  };

  /** One tick in this process; its lines. */
  const tickWith = async (/** @type {Record<string, any>} */ opts, extra = {}) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...env, RISA_CONFIG: process.env.RISA_CONFIG, ...extra };
    return tick(pathsOf(main, e), { env: e, say: () => {}, ...opts }).lines.join("\n");
  };

  it("starts one when the home is held and none is live", async () => {
    const out = await tickWith({ home: homeOf(), watcher });
    expect(watcher.spawned).toEqual([main]);
    expect(watcher.modes).toEqual(["home"]);
    expect(out).toContain("messages: started the watcher (pid 4242)");
    expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(STORE);
  });

  it("starts none when one is live on the same inbox store", async () => {
    await tickWith({ home: homeOf(), watcher });
    expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(STORE);
    watcher.spawned = [];
    liveWatcher();
    const out = await tickWith({ home: homeOf(), watcher });
    expect(watcher.spawned).toEqual([]);
    expect(watcher.killed).toEqual([]);
    expect(out).not.toContain("messages:");
  });

  it("never signals a reader's pickup pass that holds the lock, and starts one once it is done", async () => {
    const { pathsOf, stopWatcher } = await import(scripts("dispatch.mjs"));
    const pid = liveWatcher(["/fictional/loops/message.mjs", "messages", "--wait", "--main", main]);
    // The loop's start first, as on a re-exec, then a tick: no watched inbox is recorded.
    expect(stopWatcher(pathsOf(main, env), watcher.kill)).toBeNull();
    const out = await tickWith({ home: homeOf(), watcher });
    expect(watcher.killed).toEqual([]);
    expect(watcher.spawned).toEqual([]);
    expect(out).toContain(`messages: no watcher started: pid ${pid} holds its lock`);
    rmSync(join(loops, WATCH_LOCK));
    await tickWith({ home: homeOf(), watcher });
    expect(watcher.spawned).toEqual([main]);
  });

  // Releases before the asks folder's TypeScript run message-pickup.mjs: still the watcher.
  it("takes a lock holder running message-pickup.ts or an older release's .mjs for the watcher", async () => {
    const { pathsOf, stopWatcher } = await import(scripts("dispatch.mjs"));
    for (const name of ["message-pickup.ts", "message-pickup.mjs"]) {
      const pid = liveWatcher([`/fictional/releases/v0.1.0/loops/asks/${name}`, "watch", "--main", main]);
      /** @type {number[]} */
      const killed = [];
      expect(stopWatcher(pathsOf(main, env), (/** @type {number} */ k) => void killed.push(k))).toBe(pid);
      expect(killed).toEqual([pid]);
      child?.kill("SIGKILL");
    }
  });

  describe("a machine that isn't the home (console-direct)", () => {
    for (const [where, opts] of /** @type {const} */ ([
      ["away", { away: true }],
      ["unknown", { unknown: true }],
    ]))
      it(`starts one with --away when the home is ${where}`, async () => {
        const out = await tickWith({ home: homeOf(opts), watcher });
        expect(watcher.spawned).toEqual([main]);
        expect(watcher.modes).toEqual(["away"]);
        expect(out).toContain("messages: started the watcher in away mode (pid 4242)");
        expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual({ ...STORE, away: true });
      });

    it("starts none with no inbox", async () => {
      process.env.RISA_CONFIG = configWith(null);
      // No inbox: no home module, wherever the home is.
      const out = await tickWith({ home: null, watcher });
      expect(watcher.spawned).toEqual([]);
      expect(out).not.toContain("messages:");
    });

    it("leaves a live away one alone while the home stays away", async () => {
      await tickWith({ home: homeOf({ away: true }), watcher });
      watcher.spawned = [];
      liveWatcher();
      const out = await tickWith({ home: homeOf({ away: true }), watcher });
      expect(watcher.spawned).toEqual([]);
      expect(watcher.killed).toEqual([]);
      expect(out).not.toContain("messages:");
    });

    it("restarts a live one in the other mode when the home moves", async () => {
      await tickWith({ home: homeOf(), watcher });
      const pid = liveWatcher();
      watcher.kill = (k) => {
        watcher.killed.push(k);
        rmSync(join(loops, WATCH_LOCK), { force: true });
      };
      const out = await tickWith({ home: homeOf({ away: true }), watcher });
      expect(watcher.killed).toEqual([pid]);
      expect(watcher.modes).toEqual(["home", "away"]);
      expect(out).toContain(
        `messages: restarted the watcher in away mode (pid ${pid} -> 4242): it moves to away mode`,
      );
    });

    it("stops the live one when the home couldn't be read", async () => {
      const pid = liveWatcher();
      const broken = {
        homeTick: () => {
          throw new Error("no homes file");
        },
      };
      expect(await tickWith({ home: broken, watcher })).toContain(
        `messages: stopped the watcher (pid ${pid}): the home couldn't be read`,
      );
      expect(watcher.killed).toEqual([pid]);
      expect(watcher.spawned).toEqual([]);
    });

    it("the away take keeps a live session's entry, and no backlog-addressed or stale one", () => {
      const now = Date.parse("2026-11-30T12:00:00Z");
      const at = (/** @type {number} */ ago) => new Date(now - ago).toISOString();
      const from = { project: "fictional", machine: "mac-b" };
      const entries = [
        { id: "a", from, text: "go on", sentAt: at(60_000), session: "prd-widgets", via: "console" },
        { id: "b", from, text: "for the backlog", sentAt: at(60_000) },
        { id: "c", from, text: "for the backlog too", sentAt: at(60_000), session: "backlog" },
        { id: "d", from, text: "old", sentAt: at(SESSION_KEEP_MS + 60_000), session: "plan-gadgets" },
        { id: "e", from, text: "elsewhere", sentAt: at(60_000), session: "slice-gizmos-2" },
      ];
      const live = new Set(["prd-widgets"]);
      expect(awayTake(entries, { live, now }).map((m) => m.id)).toEqual(["a"]);
      expect(awayTake(entries, { live: new Set(), now })).toEqual([]);
    });
  });

  it("starts one when paused: a message is not work", async () => {
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused: { at: "x", why: "by hand" } }));
    await tickWith({ home: homeOf(), watcher });
    expect(watcher.spawned).toEqual([main]);
  });

  it("starts nothing with no watcher option", async () => {
    const out = await tickWith({ home: homeOf() });
    expect(out).not.toContain("messages:");
    expect(existsSync(join(loops, WATCH_LOCK))).toBe(false);
  });

  it("a dry run prints the start and spawns nothing", async () => {
    const out = await tickWith({ home: homeOf(), watcher, dryRun: true });
    expect(out).toContain("messages: would start the watcher");
    expect(watcher.spawned).toEqual([]);
  });

  it("RISA_MESSAGES_WATCH=off starts nothing", async () => {
    const out = await tickWith({ home: homeOf(), watcher }, { RISA_MESSAGES_WATCH: "off" });
    expect(watcher.spawned).toEqual([]);
    expect(out).not.toContain("started the watcher");
  });

  it("a project without inbox (no home module) starts nothing", async () => {
    await tickWith({ home: null, watcher });
    expect(watcher.spawned).toEqual([]);
  });

  describe("a changed or removed inbox (RISA-1107)", () => {
    /** A live watcher started on STORE, whose kill (as the real one's exit) frees the lock. */
    const startedOnStore = async () => {
      await tickWith({ home: homeOf(), watcher });
      watcher.spawned = [];
      const pid = liveWatcher();
      watcher.kill = (k) => {
        watcher.killed.push(k);
        rmSync(join(loops, WATCH_LOCK), { force: true });
      };
      return pid;
    };

    for (const [field, value] of [
      ["repo", "git@example.test:fictional/moved.git"],
      ["file", "renamed.md"],
    ])
      it(`restarts a live one when inbox.${field} changes`, async () => {
        const pid = await startedOnStore();
        const moved = { ...STORE, [field]: value };
        process.env.RISA_CONFIG = configWith(moved);
        const out = await tickWith({ home: homeOf(), watcher });
        expect(watcher.killed).toEqual([pid]);
        expect(watcher.spawned).toEqual([main]);
        expect(out).toContain(
          `messages: restarted the watcher (pid ${pid} -> 4242): its inbox store changed`,
        );
        expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(moved);
      });

    it("stops a live one whose project lost its inbox", async () => {
      const pid = await startedOnStore();
      process.env.RISA_CONFIG = configWith(null);
      // No inbox: the loop's refreshHome gives no home module.
      const out = await tickWith({ home: null, watcher });
      expect(watcher.killed).toEqual([pid]);
      expect(watcher.spawned).toEqual([]);
      expect(out).toContain(`messages: stopped the watcher (pid ${pid}): the project has no inbox any more`);
      expect(existsSync(join(loops, WATCH_INBOX))).toBe(false);
    });

    it("leaves a live one alone when the config is unchanged", async () => {
      await startedOnStore();
      const out = await tickWith({ home: homeOf(), watcher });
      expect(watcher.killed).toEqual([]);
      expect(watcher.spawned).toEqual([]);
      expect(out).not.toContain("messages:");
    });

    it("a dry run prints the restart and the stop, and acts on neither", async () => {
      const pid = await startedOnStore();
      process.env.RISA_CONFIG = configWith({ ...STORE, file: "renamed.md" });
      expect(await tickWith({ home: homeOf(), watcher, dryRun: true })).toContain(
        `messages: would restart the watcher (pid ${pid})`,
      );
      process.env.RISA_CONFIG = configWith(null);
      expect(await tickWith({ home: null, watcher, dryRun: true })).toContain(
        `messages: would stop the watcher (pid ${pid})`,
      );
      expect(watcher.killed).toEqual([]);
      expect(watcher.spawned).toEqual([]);
    });
  });
});
