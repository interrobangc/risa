// Waiting on the asks channel (listen.ts, fleet-state-3 slice 5): the waiter in
// process on one in-memory PGlite hub (its connect injected, as message-pickup-hub.test.mjs
// does) and on fakes for the failures; the two loops on a temp files folder with an injected
// waiter, store form and clock. The projects (sample, other) are fictional.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { SAFETY_SEC, asksWaiter, waitAsk, watchAsks } from "./listen.ts";
import { answerAsk, createAsk } from "./door.ts";
import { storeHooks } from "./asks-store.ts";
import { fakeAsksHub } from "../test-support/fake-asks-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** While `down` is set, a read of the asks finds no hub; `downAt`: only a read of that folder. */
const hub = vi.hoisted(() => ({ down: false, downAt: "" }));
vi.mock("./asks.ts", async (real) => {
  const m = /** @type {typeof import("./asks.ts")} */ (await real());
  const up =
    (/** @type {(...a: any[]) => any} */ read) =>
    (/** @type {any[]} */ ...args) => {
      if (hub.down || (hub.downAt && args[0] === hub.downAt)) throw new HubDown("the hub doesn't answer");
      return read(...args);
    };
  return { ...m, getAsk: up(m.getAsk), awaitingAsks: up(m.awaitingAsks) };
});

const NOBODY = { goBetween: false, tender: false, coordinator: false };

const PROJECT = "sample";
const ENV = { RISA_HUB_URL: "pglite:", RISA_MACHINE_NAME: "mac-a" };

/** @type {any} */ let db;
beforeAll(async () => {
  db = await connect("pglite:", { cache: true });
  await migrate(db);
});
afterAll(async () => {
  await db?.end();
});

/** The shared PGlite as a connection whose end leaves it open. */
const shared = async () => ({ ...db, end: async () => {} });
const notify = (/** @type {string} */ project) => db.query("select pg_notify('asks', $1)", [project]);

/** A fake connection: listen starts at once (onListen next turn); ended and stopped recorded. */
function fakeDb() {
  const f = {
    ended: false,
    stopped: false,
    /** @type {((p: string) => void) | null} */ onNotify: null,
    query: async () => [],
    end: async () => {
      f.ended = true;
    },
    listen: async (/** @type {string} */ _c, /** @type {any} */ onNotify, /** @type {any} */ onListen) => {
      f.onNotify = onNotify;
      setTimeout(() => onListen?.(), 0);
      return () => {
        f.stopped = true;
      };
    },
  };
  return f;
}

describe("asksWaiter", () => {
  it("resolves listening first, then notified for its project and not for another's", async () => {
    const w = asksWaiter({ project: PROJECT, env: ENV, connect: shared });
    try {
      expect(await w.next(5000)).toBe("listening");
      await notify("other");
      expect(await w.next(300)).toBe("timeout");
      await notify(PROJECT);
      expect(await w.next(5000)).toBe("notified");
    } finally {
      await w.close();
    }
  });

  it("wakes for any project of a list, read anew at each notification", async () => {
    let projects = [PROJECT];
    const w = asksWaiter({ project: () => projects, env: ENV, connect: shared });
    try {
      expect(await w.next(5000)).toBe("listening");
      await notify("other");
      expect(await w.next(300)).toBe("timeout");
      projects = [PROJECT, "other"];
      await notify("other");
      expect(await w.next(5000)).toBe("notified");
    } finally {
      await w.close();
    }
  });

  it("keeps a notification that came between two calls", async () => {
    const w = asksWaiter({ project: PROJECT, env: ENV, connect: shared });
    try {
      expect(await w.next(5000)).toBe("listening");
      await notify(PROJECT);
      await new Promise((r) => setTimeout(r, 50));
      expect(await w.next(5000)).toBe("notified");
    } finally {
      await w.close();
    }
  });

  it("resolves timeout after ms with no notification", async () => {
    const w = asksWaiter({ project: PROJECT, env: ENV, connect: shared });
    try {
      expect(await w.next(5000)).toBe("listening");
      const t0 = Date.now();
      expect(await w.next(200)).toBe("timeout");
      expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
    } finally {
      await w.close();
    }
  });

  it("gives timeout while the connection fails, never throws, and listening once it is back", async () => {
    let tries = 0;
    const flaky = async () => {
      tries++;
      if (tries < 3) throw new HubDown("the hub at pglite:nowhere doesn't answer");
      return fakeDb();
    };
    const w = asksWaiter({ project: PROJECT, env: ENV, connect: flaky, retryMs: 20 });
    try {
      expect(await w.next(10)).toBe("timeout");
      expect(tries).toBe(1);
      expect(await w.next(5000)).toBe("listening");
      expect(tries).toBe(3);
    } finally {
      await w.close();
    }
  });

  it("close() ends the connection and a pending next", async () => {
    const f = fakeDb();
    const w = asksWaiter({ project: PROJECT, env: ENV, connect: async () => f });
    expect(await w.next(5000)).toBe("listening");
    let ended = "";
    const pending = w.next(30_000).then((r) => (ended = r));
    await w.close();
    // Settled by the close, not its 30 s: a turn after close() it has ended.
    await new Promise((r) => setImmediate(r));
    expect(ended).toBe("timeout");
    await pending;
    expect(f.stopped).toBe(true);
    expect(f.ended).toBe(true);
    expect(await w.next(30_000)).toBe("timeout");
  });
});

/** A fake waiter: each next(ms) takes the next step (a value, or a function run then), else "timeout". */
function scripted(/** @type {any[]} */ steps, /** @type {(ms: number) => void} */ onNext = () => {}) {
  const w = {
    /** @type {number[]} */ calls: [],
    closed: false,
    next: async (/** @type {number} */ ms) => {
      w.calls.push(ms);
      onNext(ms);
      const s = steps.shift();
      return typeof s === "function" ? s() : (s ?? "timeout");
    },
    close: async () => {
      w.closed = true;
    },
  };
  return w;
}

const onHubForm = () => ({ form: "hub" });
const fail = (/** @type {string} */ msg, code = 1) => {
  throw Object.assign(new Error(msg), { code });
};

/** A temp asks folder (files) with one question; T0 its filing time. */
function folder({ defaults = false, waitMin = 30, t0 = Date.now(), push = undefined } = {}) {
  const dir = join(testTempDir("asks-listen-"), ".loops", ".asks");
  const q = createAsk(dir, {
    kind: "question",
    topic: "sample-topic",
    text: "Which colour for the proofer?",
    session: "prd-sample-topic",
    options: ["red", "blue"],
    recommended: defaults ? "1" : null,
    defaults,
    waitMin,
    ...(push ? { push } : {}),
    now: t0,
  });
  return { dir, id: q.id, q };
}

describe("waitAsk", () => {
  it("prints an answer written between two wakes at the next notified, and returns 0", async () => {
    const { dir, id } = folder();
    /** @type {string[]} */ const out = [];
    const w = scripted([
      "listening",
      () => {
        answerAsk(dir, id, "2");
        return "notified";
      },
    ]);
    const code = await waitAsk(dir, id, {
      fail,
      print: (l) => out.push(l),
      headless: () => true,
      label: () => "",
      waitLine: (a) => `ask --wait ${a.id}`,
      waiter: w,
      store: onHubForm,
    });
    expect(code).toBe(0);
    expect(out).toEqual(["blue"]);
    expect(w.calls).toEqual([SAFETY_SEC * 1000, SAFETY_SEC * 1000]);
    expect(w.closed).toBe(true);
  });

  it("wakes on a triager's settle and says it was settled (RISA-3096)", async () => {
    const { dir, id } = folder({ defaults: true, push: "go-between" });
    /** @type {string[]} */ const out = [];
    const w = scripted([
      "listening",
      () => {
        answerAsk(dir, id, "2", { settled: true });
        return "notified";
      },
    ]);
    const code = await waitAsk(dir, id, {
      fail,
      print: (l) => out.push(l),
      headless: () => true,
      label: () => "",
      waitLine: (a) => `ask --wait ${a.id}`,
      waiter: w,
      store: onHubForm,
    });
    expect(code).toBe(0);
    expect(out[0]).toBe("blue");
    expect(out[1]).toMatch(/^\(settled: /);
    expect(w.calls).toEqual([SAFETY_SEC * 1000, SAFETY_SEC * 1000]);
  });

  it("with only timeouts still settles a due default at its defaultAt", async () => {
    const t0 = Date.parse("2026-11-02T10:00:00Z");
    let t = t0;
    const { dir, id, q } = folder({ defaults: true, waitMin: 5, t0 });
    /** @type {string[]} */ const out = [];
    const w = scripted([], (ms) => {
      t += ms;
    });
    const code = await waitAsk(dir, id, {
      fail,
      print: (l) => out.push(l),
      headless: () => true,
      label: () => "",
      waitLine: (a) => `ask --wait ${a.id}`,
      poll: 2000,
      waiter: w,
      store: onHubForm,
      now: () => t,
    });
    expect(code).toBe(0);
    expect(out[0]).toBe("red");
    expect(out[1]).toMatch(/^\(defaulted: no answer in /);
    const at = t - Date.parse(q.defaultAt);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThanOrEqual(2000);
    // The safety net while the default is far; the poll once it is within a minute.
    expect(w.calls.slice(0, 4)).toEqual([60_000, 60_000, 60_000, 60_000]);
    expect(w.calls.at(-1)).toBe(2000);
  });

  it("fails with 75 at the timeout with only timeouts", async () => {
    let t = Date.now();
    const { dir, id } = folder({ t0: t });
    const w = scripted([], (ms) => {
      t += ms;
    });
    await expect(
      waitAsk(dir, id, {
        timeout: 90,
        fail,
        headless: () => true,
        label: () => "",
        waitLine: (a) => `ask --wait ${a.id}`,
        poll: 2000,
        waiter: w,
        store: onHubForm,
        now: () => t,
      }),
    ).rejects.toMatchObject({ code: 75 });
    expect(w.calls[0]).toBe(60_000);
    expect(w.calls[1]).toBe(2000);
    expect(w.closed).toBe(true);
  });

  it("returns 76 with the push and the wait to start again once no relay came in time", async () => {
    const { dir, id } = folder({ t0: Date.now() - 120_000, push: "go-between" });
    /** @type {string[]} */ const out = [];
    const wait = (/** @type {boolean} */ headless, /** @type {any} */ w) =>
      waitAsk(dir, id, {
        timeout: 0,
        fail,
        print: (l) => out.push(l),
        headless: () => headless,
        label: () => "sample",
        waitLine: (a) => `ask --wait ${a.id}`,
        windows: { relayMin: 1 },
        waiter: w,
        store: onHubForm,
      });
    // A headless asker is told nothing: the dispatcher pushes for it.
    await expect(wait(true, scripted([]))).rejects.toMatchObject({ code: 75 });
    expect(out).toEqual([]);
    expect(await wait(false, scripted([]))).toBe(76);
    expect(out[0]).toContain("Which colour for the proofer?");
    expect(out[1]).toBe(`Then start your wait again: ask --wait ${id}`);
  });

  it("rides out a hub that is down, and prints the answer once it is back", async () => {
    const { dir, id } = folder();
    /** @type {string[]} */ const out = [];
    const w = scripted([
      () => ((hub.down = true), "notified"),
      () => {
        hub.down = false;
        answerAsk(dir, id, "2");
        return "notified";
      },
    ]);
    const code = await waitAsk(dir, id, {
      fail,
      print: (l) => out.push(l),
      headless: () => true,
      label: () => "",
      waitLine: (a) => `ask --wait ${a.id}`,
      waiter: w,
      store: onHubForm,
    });
    expect([code, out]).toEqual([0, ["blue"]]);
    expect(w.calls).toHaveLength(2);
  });
});

describe("watchAsks", () => {
  it("rides out a hub that is down at the start and later, and wakes on an ask filed since", async () => {
    const { dir } = folder();
    /** @type {string[]} */ const out = [];
    /** @type {string | null} */ let made = null;
    hub.down = true;
    const w = scripted([
      () => ((hub.down = false), "listening"),
      () => ((hub.down = true), "notified"),
      () => {
        hub.down = false;
        made = createAsk(dir, {
          kind: "question",
          topic: "sample-topic",
          text: "Ship?",
          options: ["yes"],
        }).id;
        return "notified";
      },
    ]);
    const code = await watchAsks(dir, {
      print: (l) => out.push(l),
      live: () => NOBODY,
      waiter: w,
      store: onHubForm,
    });
    expect([code, out]).toEqual([0, [made]]);
    expect(w.calls).toHaveLength(3);
  });

  it("prints an ask created at the next wake, not one there at the start", async () => {
    const { dir, id: before } = folder();
    /** @type {string[]} */ const out = [];
    /** @type {string | null} */ let made = null;
    const w = scripted([
      "listening",
      () => {
        made = createAsk(dir, {
          kind: "question",
          topic: "sample-topic",
          text: "Ship the proofer today?",
          options: ["yes", "no"],
        }).id;
        return "notified";
      },
    ]);
    const code = await watchAsks(dir, {
      print: (l) => out.push(l),
      live: () => NOBODY,
      waiter: w,
      store: onHubForm,
    });
    expect(code).toBe(0);
    expect(made).not.toBe(before);
    expect(out).toEqual([made]);
    expect(w.calls).toEqual([SAFETY_SEC * 1000, SAFETY_SEC * 1000]);
    expect(w.closed).toBe(true);
  });

  describe("over the projects that share the chat (RISA-1426)", () => {
    /** @type {ReturnType<typeof fakeAsksHub>} */ let theirs;
    beforeEach(() => {
      theirs = fakeAsksHub();
      storeHooks.hub = theirs.call;
    });
    afterEach(() => {
      delete storeHooks.hub;
    });
    /** Run a watch with STEPS as its wakes, over the projects SHARED gives. */
    const run = async (
      /** @type {string} */ dir,
      /** @type {any[]} */ steps,
      shared = () => ["bakery", "mill"],
    ) => {
      /** @type {string[]} */ const out = [];
      /** @type {string[]} */ const warned = [];
      let at = Date.now();
      const code = await watchAsks(dir, {
        print: (l) => out.push(l),
        warn: (l) => warned.push(l),
        live: () => NOBODY,
        // Each wake is a safety pass on, so the projects are asked again.
        waiter: scripted([...steps, () => fail("the watch waited")], () => (at += SAFETY_SEC * 1000)),
        store: onHubForm,
        now: () => at,
        shared,
      });
      return { code, out, warned };
    };

    it("ends on a new question of one, named with its project", async () => {
      const { dir } = folder();
      theirs.file("bakery");
      const r = await run(dir, ["listening", () => (theirs.file("bakery"), "notified")]);
      expect(r).toEqual({ code: 0, out: ["bakery/a2"], warned: [] });
      // One filed between two watches is told by the next, and nothing told before.
      theirs.file("mill");
      expect((await run(dir, [])).out).toEqual(["mill/a1"]);
    });

    it("goes on with the others while one is down, and tells nothing again once it is back", async () => {
      const { dir } = folder();
      await run(dir, [() => (theirs.file("bakery"), "notified")]);
      theirs.down.add("bakery");
      const r = await run(dir, [() => (theirs.file("mill"), "notified")]);
      expect(r).toEqual({ code: 0, out: ["mill/a1"], warned: [expect.stringMatching(/bakery's questions/)] });
      theirs.down.clear();
      const back = await run(dir, ["listening", () => (theirs.file("mill"), "notified")]);
      expect(back.out).toEqual(["mill/a2"]);
      // Back in the midst of that watch, its question is in the record it left.
      expect((await run(dir, [() => (theirs.file("mill"), "notified")])).out).toEqual(["mill/a3"]);
    });

    it("keeps what was told of one that comes back during a watch from the next watch too", async () => {
      const { dir } = folder();
      await run(dir, [() => (theirs.file("bakery"), "notified")]);
      theirs.down.add("bakery");
      const again = await run(dir, [
        () => (theirs.down.clear(), "timeout"),
        () => (theirs.file("mill"), "notified"),
      ]);
      expect(again.out).toEqual(["mill/a1"]);
      expect((await run(dir, [() => (theirs.file("mill"), "notified")])).out).toEqual(["mill/a2"]);
    });

    it("goes on with the others while its own can't be read, and tells its own once they can", async () => {
      const { dir } = folder();
      await run(dir, [() => (theirs.file("bakery"), "notified")]);
      const broken = join(dir, "a99.json");
      writeFileSync(broken, "{");
      const r = await run(dir, [() => (theirs.file("mill"), "notified")]);
      expect(r).toEqual({ code: 0, out: ["mill/a1"], warned: [expect.stringMatching(/own questions/)] });
      rmSync(broken);
      const back = await run(dir, ["listening", () => (theirs.file("mill"), "notified")]);
      expect(back.out).toEqual(["mill/a2"]);
    });

    it("tells the others' while the hub fails its own list alone", async () => {
      const { dir } = folder();
      await run(dir, [() => (theirs.file("bakery"), "notified")]);
      hub.downAt = dir;
      theirs.file("mill");
      expect((await run(dir, [])).out).toEqual(["mill/a1"]);
      hub.downAt = "";
    });

    it("hears what waits in a project that joins during the watch", async () => {
      const { dir } = folder();
      theirs.file("mill");
      let on = ["bakery"];
      const r = await run(dir, ["listening", () => ((on = ["bakery", "mill"]), "timeout")], () => on);
      expect(r.out).toEqual(["mill/a1"]);
    });
  });

  // The gap between one watch's exit and the next watch's start (RISA-1787).
  describe("a question filed between two watches", () => {
    const file = (/** @type {string} */ dir) => join(dir, ".watch-seen.json");
    const ask = (/** @type {string} */ dir, /** @type {any} */ extra = {}) =>
      createAsk(dir, {
        kind: "question",
        topic: "sample-topic",
        text: "Ship the proofer today?",
        options: ["yes", "no"],
        ...extra,
      }).id;
    /** A waiter that must not be slept on. */
    const never = () => ({
      next: async () => {
        throw new Error("the watch waited");
      },
      close: async () => {},
    });
    /** Run a watch on DIR with WAITER; its printed lines. */
    const watch = async (/** @type {string} */ dir, /** @type {any} */ waiter, live = () => NOBODY) => {
      /** @type {string[]} */ const out = [];
      const code = await watchAsks(dir, { print: (l) => out.push(l), live, waiter, store: onHubForm });
      return { code, out };
    };
    /** A first watch that prints a question filed while it waits; that question's id. */
    const firstWatch = async (/** @type {string} */ dir) => {
      /** @type {string} */ let made = "";
      const r = await watch(dir, scripted(["listening", () => ((made = ask(dir)), "notified")]));
      expect(r).toEqual({ code: 0, out: [made] });
      return made;
    };

    it("prints a question filed after the last watch exited at once, without waiting", async () => {
      const { dir } = folder();
      await firstWatch(dir);
      const gap = ask(dir);
      expect(await watch(dir, never())).toEqual({ code: 0, out: [gap] });
    });

    it("does not print again what the last watch printed and the session left unrelayed", async () => {
      const { dir, id: before } = folder();
      const printed = await firstWatch(dir);
      /** @type {string} */ let later = "";
      const w = scripted(["listening", () => ((later = ask(dir)), "notified")]);
      const r = await watch(dir, w);
      expect(r).toEqual({ code: 0, out: [later] });
      expect([before, printed]).not.toContain(later);
      expect(w.calls.length).toBe(2);
      // The record now holds the one it printed too: the next watch still waits.
      await expect(watch(dir, never())).rejects.toThrow("the watch waited");
    });

    for (const [name, prep] of /** @type {const} */ ([
      ["no record", () => {}],
      ["a corrupt record", (/** @type {string} */ dir) => writeFileSync(file(dir), "{not json")],
    ])) {
      it(`with ${name}, waits as before: what is there at the start is not printed`, async () => {
        const { dir } = folder();
        ask(dir);
        prep(dir);
        /** @type {string} */ let later = "";
        const w = scripted(["listening", () => ((later = ask(dir)), "notified")]);
        expect(await watch(dir, w)).toEqual({ code: 0, out: [later] });
        expect(w.calls.length).toBe(2);
      });
    }

    it("does not print at the start a question held for the tender", async () => {
      const { dir } = folder();
      await firstWatch(dir);
      ask(dir, { for: "tender", push: "go-between" });
      const tender = () => ({ ...NOBODY, tender: true });
      await expect(watch(dir, never(), tender)).rejects.toThrow("the watch waited");
    });

    it("a watch that ends any other way (killed, the hub down) leaves the record as it was", async () => {
      const { dir } = folder();
      await firstWatch(dir);
      const was = readFileSync(file(dir), "utf8");
      const down = {
        next: async () => {
          ask(dir);
          throw new HubDown("the hub at pglite:nowhere doesn't answer");
        },
        close: async () => {},
      };
      await expect(watch(dir, down)).rejects.toThrow(HubDown);
      expect(readFileSync(file(dir), "utf8")).toBe(was);
    });
  });
});
