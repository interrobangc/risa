// `risa backlog` through its front (backlog-front.ts), both sides real: the backlog on a test hub,
// plans, preferences and memory in a private store. What the words of other areas do is their own
// tests'; here, that each reaches its owner with the backlog's waiting entries filed first, its
// refusals and exit codes, and that a topic planned only in the store is planned for every reader.
// The front runs in this process (hub-home.test.mjs does the same), but where a case names a process.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BACKLOG,
  T0,
  backlog as backlogChild,
  down,
  entry,
  entryFiles,
  envOf,
  notesOf,
  put,
  setClock,
  side,
  toldOnHub,
  useQueueFixture,
} from "../../backlog/test-backlog-queue-fixture.mjs";
import { tickRead, telling } from "../../backlog/door.ts";
import { sendNotices } from "./backlog-notices.ts";
import { send } from "./message-send.ts";
import { loadConfig } from "../config/config.ts";
import { storeTopics, writePlans } from "../planning/door.ts";
import { writePrefs } from "../roles/prefs-home.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { startRead } from "./start-read.ts";

useQueueFixture("backlog-front-");

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
/** `backlog ARGS` in this process, as the child would run it. */
const backlog = (/** @type {string[]} */ args, { env = /** @type {Record<string, string>} */ ({}) } = {}) =>
  runInProc(BACKLOG, args, { cwd: side.dir, env: envOf(env) });

const LIB = new URL("../shared/lib.sh", import.meta.url).pathname;
const ALONE = new URL("../../backlog/backlog.mjs", import.meta.url).pathname;
const config = () => ({ name: "sample", inbox: { repo: side.remote, planning: true } });
/** Another machine's write to the store. */
const elsewhere = () => ({ env: { RISA_INBOX_STORE: join(side.root, "t/other-clones") }, log: () => {} });
const plan = (/** @type {string} */ topic) =>
  writePlans(config(), topic, () => ({ plan: `# ${topic}\n` }), "a plan", elsewhere());
/** FN with this process on the side's environment. @template T @param {() => T} fn @returns {T} */
const onSide = (fn) => {
  const saved = { ...process.env };
  Object.assign(process.env, envOf());
  try {
    return fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
};
/** The tick's read of the side. */
const tick = (opts = {}) =>
  onSide(() =>
    tickRead(loadConfig(), side.dir, { env: process.env, planned: storeTopics, areas: () => null, ...opts }),
  );
const stateOf = (/** @type {{ topic: string, state: string }[]} */ rows) =>
  rows.find((r) => r.topic === "garden")?.state;

describe("a word of another area", () => {
  it("runs with the backlog's waiting entries filed first", async () => {
    // One word stands for all: the queue is filed before the command picks which area's word runs.
    plan("garden");
    expect((await backlog(["note", "B-1", "waited for plans"], { env: down })).out).toMatch(/^queued f\d+/);
    // Past the quiet a dead hub leaves.
    setClock(T0 + 60);
    const r = await backlogChild(["plans", "show", "garden", "plan"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("# garden");
    expect(entryFiles()).toEqual([]);
    expect(notesOf("B-1")).toContain("waited for plans");
  });

  // The plans' own are plan-copy.test.mjs's, through this same front.
  it("reaches its owner in every form the usage lists", async () => {
    writePrefs(config(), "# Preferences\n", "taste", elsewhere());
    const claude = ["--config-dir", join(side.root, "claude")];
    for (const [args, status, says] of /** @type {[string[], number, string][]} */ ([
      [["prefs", "show"], 0, "# Preferences"],
      [["prefs", "pull"], 0, ""],
      [["prefs", "save", "-m", "no edit"], 0, ""],
      [["memory", "status", ...claude], 0, ""],
      [["memory", "sync", ...claude], 0, ""],
      [["memory", "sync", "--when", "end", "--quiet", ...claude], 0, ""],
      [["memory", "notice"], 0, ""],
      [["memory", "retire", ...claude], 0, ""],
      [["memory", "retire", "--undo", ...claude], 0, ""],
    ])) {
      const r = await backlog(args);
      expect(r.status, `${args.join(" ")}: ${r.err}`).toBe(status);
      expect(r.out).toContain(says);
      expect(r.err).not.toMatch(/^\s+at /m);
    }
  });

  it("refuses in one line with its exit code: 2 for a wrong command line, else 1", async () => {
    for (const [args, status, says] of /** @type {[string[], number, string][]} */ ([
      [["plans", "mend"], 2, 'unknown plans command "mend"'],
      [["plans", "show", "plan", "garden"], 2, "looks swapped"],
      [["plans", "show", "garden", "plan"], 1, "garden-plan.md"],
      [["plans", "save", "garden"], 1, "garden"],
      [["plans", "status", "Garden!"], 1, "isn't a topic"],
      [["prefs", "mend"], 1, 'unknown prefs command "mend"'],
      [["memory", "mend"], 1, 'unknown memory command "mend"'],
      [["memory", "retire"], 2, "preferences"],
    ])) {
      const r = await backlog(args);
      expect(r.status, `${args.join(" ")}: ${r.err}`).toBe(status);
      expect(r.err).toContain(says);
      expect(r.err).not.toMatch(/^\s+at /m);
    }
  });

  it("is in the usage, alone and among them all", async () => {
    const [own, all] = [await backlog(["plans", "--help"]), await backlog(["help"])];
    expect(own.out).toContain("backlog plans save");
    expect(own.out).not.toContain("backlog prefs");
    for (const cmd of ["add", "plans pull", "prefs show", "memory sync", "prd list"])
      expect(all.out).toContain(`backlog ${cmd}`);
  });
});

describe("a topic planned only in the store", () => {
  it("is planned through the front, in the list and on its own", async () => {
    expect(stateOf(JSON.parse((await backlog(["prd", "list", "--json"])).out))).toBe("to-write");
    plan("garden");
    const list = await backlog(["prd", "list", "--json"]);
    expect(stateOf(JSON.parse(list.out))).toBe("planned");
    expect(JSON.parse((await backlog(["prd", "show", "garden", "--json"])).out).state).toBe("planned");
  });

  it("is planned through the shell's backlog_run", () => {
    plan("garden");
    const sh = runGroup(
      "bash",
      ["-c", 'source "$1"; find_repo >/dev/null 2>&1; backlog_run prd list --json', "x", LIB],
      { cwd: side.dir, encoding: "utf8", env: envOf() },
    );
    expect(stateOf(JSON.parse(String(sh.stdout))), String(sh.stderr)).toBe("planned");
  });

  it("is planned in the tick's read and a start's", () => {
    plan("garden");
    expect(stateOf(tick({ fetch: true }).rows)).toBe("planned");
    const start = onSide(() => startRead(side.dir, "garden"));
    expect(stateOf(start.rows ?? [])).toBe("planned");
    expect(start.plan).toBe("# garden\n");
    expect(start.items?.map((i) => i.id)).toEqual(["B-2", "B-3"]);
  });

  it("has no state from the backlog's own command, which was told no plans: it refuses", () => {
    const alone = (/** @type {string[]} */ ...args) => {
      const r = runGroup("node", [ALONE, ...args], { cwd: side.dir, encoding: "utf8", env: envOf() });
      return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
    };
    for (const args of [
      ["prd", "list"],
      ["prd", "show", "garden"],
    ]) {
      const r = alone(...args);
      expect([r.status, r.out]).toEqual([1, ""]);
      expect(r.err).toContain("wasn't handed in");
    }
    // What needs no state still runs.
    expect(alone("list", "--json").status).toBe(0);
  });
});

describe("a topic that claims an area of the repo's map", () => {
  it("has its paths through the front, and is refused by the backlog's own command, handed no areas", async () => {
    plan("garden");
    const map = join(side.dir, "docs/context-map.json");
    const context = { name: "shop", purpose: "The till.", modules: ["shop/"] };
    mkdirSync(join(side.dir, "docs"), { recursive: true });
    writeFileSync(map, JSON.stringify({ contexts: [context] }));
    try {
      const set = await backlog(["prd", "set", "garden", "hot=context:shop"]);
      expect([set.status, set.err]).toEqual([0, ""]);
      const rows = JSON.parse((await backlog(["prd", "list", "--json"])).out);
      const row = rows.find((/** @type {{ topic: string }} */ r) => r.topic === "garden");
      expect(row.hotPaths).toEqual(["loops/shop/", "shop/"]);
      const wrong = await backlog(["prd", "set", "garden", "hot=context:barn"]);
      expect(wrong.status).toBe(1);
      expect(wrong.err).toContain("doesn't define (its contexts: shop)");
      const alone = runGroup("node", [ALONE, "prd", "set", "garden", "hot=context:shop"], {
        cwd: side.dir,
        encoding: "utf8",
        env: envOf(),
      });
      expect([alone.status, String(alone.stdout)]).toEqual([1, ""]);
      expect(String(alone.stderr)).toContain("wasn't handed in");
    } finally {
      rmSync(map);
    }
  });
});

describe("what the backlog finds that must be told", () => {
  /** A filing queued while the hub is down, which the backlog's rules refuse once it is back. */
  const refusedEntry = async () => {
    expect((await backlogChild(["set", "B-2", "prd=gone"], { env: down })).out).toMatch(/^queued f1: /);
    setClock(T0 + 60);
  };

  it("is told once, by the first that can: a reader that dies before telling leaves it to the next", async () => {
    await refusedEntry();
    // The backlog's own command files the queue and tells nobody, as a sender that died would.
    const alone = runGroup("node", [ALONE, "list"], { cwd: side.dir, encoding: "utf8", env: envOf() });
    expect(alone.status, String(alone.stderr)).toBe(0);
    expect(toldOnHub()).toEqual([]);
    // A send that fails says so, and leaves it too.
    const failed = await backlog(["list"], { env: { RISA_MACHINE_KEY: join(side.dir, "risa.json/no.key") } });
    expect(failed.status).toBe(0);
    expect(failed.err).toEqual(lineWith(/\brefused\b.*\bnot told\b/));
    expect(toldOnHub()).toEqual([]);
    for (let i = 0; i < 2; i++) expect((await backlog(["list"])).status).toBe(0);
    expect(toldOnHub().map((/** @type {any} */ m) => m.text)).toEqual([
      expect.stringContaining("f1 set B-2 prd=gone"),
    ]);
  });

  it("is told by a command that fails, before it ends", async () => {
    await refusedEntry();
    const r = await backlog(["show", "B-99"]);
    expect(r.status).toBe(1);
    expect(toldOnHub()).toHaveLength(1);
  });

  it("comes back from the tick's read until it is told", async () => {
    await refusedEntry();
    const read = () => tick().notices;
    const [notice] = read();
    expect(notice).toMatchObject({ main: side.dir, project: "sample", ids: ["f1"] });
    expect(toldOnHub()).toEqual([]);
    setClock(T0 + 120);
    await backlog(["list"]);
    expect(toldOnHub()).toHaveLength(1);
    expect(read()).toEqual([]);
  });

  /** The notices a reader finds, not sent. */
  const found = () => tick().notices;

  it("is told once though a sender died after its send, and more was refused since", async () => {
    await refusedEntry();
    onSide(() => {
      for (const n of found())
        for (const t of telling(n))
          send({ main: n.main, project: n.project, text: t.text, session: "backlog", storeId: t.id });
    });
    expect(toldOnHub()).toHaveLength(1);
    // Queued with the hub up, whose "down" the outbox would remember.
    expect(put(side.queue, entry(["set", "B-2", "prd=lost"]))).toBe(2);
    setClock(T0 + 120);
    expect((await backlog(["list"])).status).toBe(0);
    const texts = toldOnHub().map((/** @type {any} */ m) => m.text);
    expect(texts).toHaveLength(2);
    expect(texts.filter((/** @type {string} */ t) => t.includes("f1 set"))).toHaveLength(1);
    expect(texts.filter((/** @type {string} */ t) => t.includes("f2 set"))).toHaveLength(1);
    expect(found()).toEqual([]);
  });

  it("is told once by two readers that both found it, the second sending after the first", async () => {
    await refusedEntry();
    const [first, second] = [found(), found()];
    expect(second).toHaveLength(1);
    /** @type {string[]} */
    const said = [];
    onSide(() => {
      sendNotices(first, () => {});
      sendNotices(second, (line) => said.push(line));
    });
    expect(said).toEqual([]);
    expect(toldOnHub()).toHaveLength(1);
  });

  it("is told whole by a reader that found less of it than one that hasn't sent yet", async () => {
    await refusedEntry();
    const older = found();
    put(side.queue, entry(["set", "B-2", "prd=lost"]));
    const newer = found();
    expect(newer.flatMap((n) => n.ids)).toEqual(["f1", "f2"]);
    // The newer names the message of both, and is about to send it.
    expect(onSide(() => newer.flatMap(telling))).toHaveLength(1);
    onSide(() => {
      sendNotices(older, () => {});
      sendNotices(newer, () => {});
    });
    const [message, ...more] = toldOnHub();
    expect(more).toEqual([]);
    expect(message.text).toContain("f1 set");
    expect(message.text).toContain("f2 set");
    expect(found()).toEqual([]);
  });

  it("is told by a start's read", async () => {
    await refusedEntry();
    onSide(() => startRead(side.dir, "garden"));
    expect(toldOnHub()).toHaveLength(1);
  });
});

it("a word only its caller completes is refused by the backlog's own command, with nothing written", () => {
  for (const cmd of ["unblock", "ci-file", "to-store"]) {
    const r = runGroup("node", [ALONE, cmd], { cwd: side.dir, encoding: "utf8", env: envOf(), input: "{}" });
    expect([r.status, String(r.stdout)], cmd).toEqual([1, ""]);
    expect(String(r.stderr)).toContain("wasn't handed in");
  }
});

describe("a fault filed as new while the hub is down", () => {
  it("is queued by risa report file, as the add it is", () => {
    const report = new URL("./report.ts", import.meta.url).pathname;
    const r = runGroup(
      "node",
      [report, "file", "The well pump rattles", "--new", "--prd", "garden", "--session", "prd-garden"],
      { cwd: side.dir, encoding: "utf8", env: envOf(down) },
    );
    expect(r.status, String(r.stderr)).toBe(0);
    expect(String(r.stdout)).toMatch(/^queued f1: /);
    expect(entryFiles()).toEqual(["f1.json"]);
  });
});
