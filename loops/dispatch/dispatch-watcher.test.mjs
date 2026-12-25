// The dispatcher keeps the message watcher alive: the pure action, and a tick in this
// process with a stand-in for fleet's door (who leads) and a fake watcher (nothing real is
// started). All projects and machines are fictional.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { realWatcher, watcherAction } from "../dispatch.mjs";
import { watchLockOf } from "../messaging/watch-lock.ts";
import { WATCH_INBOX } from "../messaging/watch-record.ts";
import { startWatch } from "../messaging/watch-start.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { leadDoor, leadsHere, ledBy } from "../test-support/test-lead.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { env, loops, main, root, scripts, useDispatchRepo } from "./dispatch-fixture.mjs";

describe("watcherAction", () => {
  it("starts one where it may run and none is live, stops a live one only when the watch is off", () => {
    expect(watcherAction({ holds: true, alive: false })).toBe("start");
    expect(watcherAction({ holds: true, alive: true })).toBe("none");
    expect(watcherAction({ holds: false, alive: true })).toBe("none");
    expect(watcherAction({ holds: false, alive: false })).toBe("none");
    expect(watcherAction({ holds: false, alive: true, off: true })).toBe("stop");
    expect(watcherAction({ holds: false, alive: false, off: true })).toBe("none");
  });

  it("restarts a live one whose inbox store changed, and only a live one it may run", () => {
    expect(watcherAction({ holds: true, alive: true, changed: true })).toBe("restart");
    expect(watcherAction({ holds: true, alive: false, changed: true })).toBe("start");
    expect(watcherAction({ holds: false, alive: true, changed: true })).toBe("none");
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

  /**
   * A stand-in for fleet's door: this machine leads the project, or with AWAY another machine does, or with
   * UNKNOWN the hub gave no answer.
   */
  const leadIs = ({ away = false, unknown = false } = {}) =>
    leadDoor(
      {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "fictional", store: {} }),
        inboxKeeper: () => null,
      },
      { fictional: unknown ? { unknown: "the hub gave no answer" } : away ? ledBy("mac-b") : leadsHere },
      "mac-a",
    );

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

  /** @type {{ spawned: string[], killed: number[],
   *   spawn: (m: string, e: NodeJS.ProcessEnv) => number, kill: (pid: number) => void }} */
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
      killed: [],
      spawn: (m) => (watcher.spawned.push(m), 4242),
      kill: (pid) => void watcher.killed.push(pid),
    };
    rmSync(watchLockOf(main), { force: true });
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
    rmSync(watchLockOf(main), { force: true });
    rmSync(join(loops, WATCH_INBOX), { force: true });
  });

  /** A live holder of the lock: a sleeping process, its command line ending in ARGS (a watcher's). */
  const liveWatcher = (args = ["/fictional/loops/message-pickup.ts", "watch", "--main", main]) => {
    child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", ...args], { stdio: "ignore" });
    mkdirSync(loops, { recursive: true });
    writeFileSync(watchLockOf(main), `${child.pid}\n`);
    return /** @type {number} */ (child.pid);
  };

  /** One tick in this process; its lines. */
  const tickWith = async (/** @type {Record<string, any>} */ opts, extra = {}) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...env, RISA_CONFIG: process.env.RISA_CONFIG, ...extra };
    return tick(pathsOf(main, e), { env: e, say: () => {}, ...opts }).lines.join("\n");
  };

  it("starts one on the lead when none is live", async () => {
    const out = await tickWith({ home: leadIs(), watcher });
    expect(watcher.spawned).toEqual([main]);
    expect(out).toContain("messages: started the watcher (pid 4242)");
    expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(STORE);
  });

  it("starts none when one is live on the same inbox store", async () => {
    await tickWith({ home: leadIs(), watcher });
    expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(STORE);
    watcher.spawned = [];
    liveWatcher();
    const out = await tickWith({ home: leadIs(), watcher });
    expect(watcher.spawned).toEqual([]);
    expect(watcher.killed).toEqual([]);
    expect(out).not.toContain("messages:");
  });

  it("never signals a reader's pickup pass that holds the lock, and starts one once it is done", async () => {
    const { pathsOf, stopWatcher } = await import(scripts("dispatch.mjs"));
    const pid = liveWatcher(["/fictional/loops/message.mjs", "messages", "--wait", "--main", main]);
    // The loop's start first, as on a re-exec, then a tick: no watched inbox is recorded.
    expect(stopWatcher(pathsOf(main, env), watcher.kill)).toBeNull();
    const out = await tickWith({ home: leadIs(), watcher });
    expect(watcher.killed).toEqual([]);
    expect(watcher.spawned).toEqual([]);
    expect(out).toContain(`messages: no watcher started: pid ${pid} holds its lock`);
    rmSync(watchLockOf(main));
    await tickWith({ home: leadIs(), watcher });
    expect(watcher.spawned).toEqual([main]);
  });

  // The release before messaging's own folder runs the watcher from loops/asks/.
  it("leaves a watcher an older release runs from loops/asks/, starts none beside it, and stops it", async () => {
    const { pathsOf, stopWatcher } = await import(scripts("dispatch.mjs"));
    await tickWith({ home: leadIs(), watcher });
    watcher.spawned = [];
    const old = join(root, "releases/v0.39.0/loops/asks/message-pickup.ts");
    mkdirSync(dirname(old), { recursive: true });
    writeFileSync(old, "setTimeout(() => {}, 60_000);\n");
    const held = spawn(process.execPath, [old, "watch", "--main", main], { stdio: "ignore" }); // raw-child: killed below
    child = held;
    writeFileSync(watchLockOf(main), `${held.pid}\n`);
    await tickWith({ home: leadIs(), watcher });
    expect([watcher.spawned, watcher.killed]).toEqual([[], []]);
    let launched = 0;
    expect(startWatch(main, {}, Date.now(), { force: true, launch: () => ++launched })).toBeNull();
    expect(launched).toBe(0);
    const ended = new Promise((r) => held.on("exit", (_code, signal) => r(signal)));
    expect(stopWatcher(pathsOf(main, env))).toBe(held.pid);
    expect(await ended).toBe("SIGTERM");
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

  describe("a machine that isn't the lead", () => {
    for (const [where, opts] of /** @type {const} */ ([
      ["another machine's", { away: true }],
      ["unknown", { unknown: true }],
    ]))
      it(`starts one as the lead does when the lead is ${where}: one mode`, async () => {
        const out = await tickWith({ home: leadIs(opts), watcher });
        expect(watcher.spawned).toEqual([main]);
        expect(out).toContain("messages: started the watcher (pid 4242)");
        expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(STORE);
      });

    it("starts none with no inbox", async () => {
      process.env.RISA_CONFIG = configWith(null);
      // No inbox: fleet's door isn't loaded, whoever leads.
      const out = await tickWith({ home: null, watcher });
      expect(watcher.spawned).toEqual([]);
      expect(out).not.toContain("messages:");
    });

    it("leaves a live one alone when the lead moves away, and when it comes back", async () => {
      await tickWith({ home: leadIs(), watcher });
      watcher.spawned = [];
      liveWatcher();
      for (const opts of [{ away: true }, { unknown: true }, {}]) {
        const out = await tickWith({ home: leadIs(opts), watcher });
        expect(out).not.toContain("messages:");
      }
      expect(watcher.spawned).toEqual([]);
      expect(watcher.killed).toEqual([]);
    });
  });

  it("starts one when paused: a message is not work", async () => {
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused: { at: "x", why: "by hand" } }));
    await tickWith({ home: leadIs(), watcher });
    expect(watcher.spawned).toEqual([main]);
  });

  it("starts nothing with no watcher option", async () => {
    const out = await tickWith({ home: leadIs() });
    expect(out).not.toContain("messages:");
    expect(existsSync(watchLockOf(main))).toBe(false);
  });

  it("a dry run prints the start and spawns nothing", async () => {
    const out = await tickWith({ home: leadIs(), watcher, dryRun: true });
    expect(out).toContain("messages: would start the watcher");
    expect(watcher.spawned).toEqual([]);
  });

  it("RISA_MESSAGES_WATCH=off starts nothing", async () => {
    const out = await tickWith({ home: leadIs(), watcher }, { RISA_MESSAGES_WATCH: "off" });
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
      await tickWith({ home: leadIs(), watcher });
      watcher.spawned = [];
      const pid = liveWatcher();
      watcher.kill = (k) => {
        watcher.killed.push(k);
        rmSync(watchLockOf(main), { force: true });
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
        const out = await tickWith({ home: leadIs(), watcher });
        expect(watcher.killed).toEqual([pid]);
        expect(watcher.spawned).toEqual([main]);
        expect(out).toContain(
          `messages: restarted the watcher (pid ${pid} -> 4242): its inbox store changed`,
        );
        expect(JSON.parse(readFileSync(join(loops, WATCH_INBOX), "utf8"))).toEqual(moved);
      });

    it("leaves a live one alone when the config is unchanged", async () => {
      await startedOnStore();
      const out = await tickWith({ home: leadIs(), watcher });
      expect(watcher.killed).toEqual([]);
      expect(watcher.spawned).toEqual([]);
      expect(out).not.toContain("messages:");
    });

    it("a dry run prints the restart and the stop (the watch off), and acts on neither", async () => {
      const pid = await startedOnStore();
      process.env.RISA_CONFIG = configWith({ ...STORE, file: "renamed.md" });
      expect(await tickWith({ home: leadIs(), watcher, dryRun: true })).toContain(
        `messages: would restart the watcher (pid ${pid})`,
      );
      process.env.RISA_CONFIG = configWith(null);
      expect(await tickWith({ home: null, watcher, dryRun: true }, { RISA_MESSAGES_WATCH: "off" })).toContain(
        `messages: would stop the watcher (pid ${pid})`,
      );
      expect(watcher.killed).toEqual([]);
      expect(watcher.spawned).toEqual([]);
    });
  });
});
