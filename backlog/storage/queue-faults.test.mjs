// The filing queue (fleet-backlog slice 4) against a faulty hub: slow, lossy (a write stored,
// its answer lost), stale or on an older schema, injected into the command's process
// (test-hub-hook.mjs), on the fictional moved project of test-backlog-queue-fixture.mjs. The
// command that files afterwards, with no fault, runs in this process (test-backlog-inproc.mjs).
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listMessages } from "../../loops/messaging/messages.ts";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { put, refused, unfiled } from "./queue.ts";
import {
  BACKLOG,
  DEAD_HUB,
  T0,
  backlog,
  call,
  clockNow,
  down,
  entry,
  entryFiles,
  envOf,
  hubCalls,
  hubItems,
  notesOf,
  setClock,
  side,
  together,
  useQueueFixture,
} from "../test-backlog-queue-fixture.mjs";
import { replace, sit } from "../../loops/test-support/test-seats.ts";
import { lineWith } from "../../loops/test-support/line-with.ts";

useQueueFixture("backlog-queue-faults-");

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../test-backlog-inproc.mjs");
/** `backlog ARGS` on the hub as it is, in this process. */
const here = (/** @type {string[]} */ args, env = {}) =>
  runInProc(BACKLOG, args, { cwd: side.dir, env: envOf(env) });
/** Its `list`, which files what waits first. */
const list = (env = {}) => here(["list"], env);

describe("the six on a moved project", () => {
  it(
    "a write that finds the switch mid-write goes through the queue: stored, unanswered, filed once (RISA-1918)",
    async () => {
      // A clone that has never fetched: the switch is first seen on the tip, inside the write.
      const fresh = { RISA_INBOX_STORE: join(side.dir, "..", "fresh-clones") };
      const lose = join(side.dir, "..", "lost");
      const r = await backlog(["add", "bug", "Moles under the lawn", "--prd", "garden", "--anyway"], {
        env: { ...fresh, T_HUB_LOSE: lose },
      });
      expect(r, r.err).toMatchObject({
        status: 0,
        out: expect.stringMatching(/^queued f1: [^\n]*$/),
      });
      expect(existsSync(lose)).toBe(true);
      setClock(T0 + 60);
      expect((await list(fresh)).err).toEqual(lineWith(/\bf1 earlier\b/));
      expect(hubItems().filter((/** @type {any} */ x) => x.title === "Moles under the lawn")).toHaveLength(1);
    },
    scaledWait(120_000),
  );

  it(
    "a stored, unanswered claim whose item was claimed by another since is filed earlier, not refused",
    async () => {
      const lose = join(side.dir, "..", "lost");
      const r = await backlog(["claim", "B-2", "--as", "prd/garden"], { env: { T_HUB_LOSE: lose } });
      expect(r.out).toMatch(/^queued f1: /);
      // Released and claimed by another meanwhile: the claim's own edit would now refuse.
      const read = call("backlog.read", { project: "sample", archived: true });
      const b2 = read.items.find((/** @type {any} */ x) => x.id === "B-2");
      expect(b2.owner).toBe("prd/garden");
      expect(
        call("backlog.write", { project: "sample", rev: read.rev, put: [{ ...b2, owner: "prd/orchard" }] }),
      ).toMatchObject({ ok: true });
      setClock(T0 + 60);
      const next = await list();
      expect(next.err).toEqual(lineWith(/\bf1 earlier\b/));
      expect(refused(side.queue)).toEqual([]);
      expect(entryFiles()).toEqual([]);
      expect(listMessages(side.box)).toEqual([]);
      expect(hubItems().find((/** @type {any} */ x) => x.id === "B-2").owner).toBe("prd/orchard");
    },
    scaledWait(120_000),
  );
});

describe("a command killed between its entry's write and its removal", () => {
  it.each([
    ["before the hub is asked", "backlog.read", "f1"],
    ["before the hub's write", "backlog.write", "f1"],
    ["after the hub's write, its answer unread", "backlog.write:done", "f1 earlier"],
  ])(
    "%s: the next command files it, written once",
    async (_when, at, filed) => {
      const killed = await backlog(["note", "B-1", "moss on the gate"], { env: { T_HUB_KILL: at } });
      expect(killed).toMatchObject({ signal: "SIGKILL", out: "" });
      expect(entryFiles()).toEqual(["f1.json"]);
      expect((await list()).err).toEqual(lineWith("filed", `(${filed})`));
      expect(entryFiles()).toEqual([]);
      expect(notesOf("B-1").split("moss on the gate")).toHaveLength(2);
    },
    scaledWait(120_000),
  );
});

describe("draining", () => {
  it(
    "refuses a change queued by a session since replaced in its seat, and files the next",
    async () => {
      const url = String(envOf().RISA_HUB_URL);
      const seat = { project: "sample", role: "backlog" };
      await sit(url, { ...seat, machine: "galley", launch: "g1" });
      put(side.queue, { ...entry(["note", "B-1", "from-the-old"]), launch: "g1" });
      put(side.queue, entry(["note", "B-1", "from-a-terminal"]));
      await replace(url, { ...seat, machine: "pantry", launch: "p1" });
      await list();
      expect(refused(side.queue).map((/** @type {any} */ e) => e.refused)).toEqual([
        expect.stringContaining("was taken over"),
      ]);
      expect(unfiled(side.queue)).toEqual([]);
      expect(notesOf("B-1")).toContain("from-a-terminal");
      expect(notesOf("B-1")).not.toContain("from-the-old");
    },
    scaledWait(120_000),
  );

  it(
    "three started against a hub slow to refuse all queue, one hub call in all; a fourth makes none",
    async () => {
      const env = { RISA_HUB_URL: DEAD_HUB, T_HUB_DELAY_MS: "800", T_HUB_DOWN: "1" };
      const rs = await together(["one", "two", "three"].map((w) => ({ args: ["note", "B-1", w], env })));
      for (const r of rs) {
        expect(r.status, r.err).toBe(0);
        expect(r.out).toMatch(/^queued f\d: note B-1 \w+/);
        expect(r.err).not.toMatch(/locked/);
      }
      expect(hubCalls()).toHaveLength(1);
      const fourth = await backlog(["note", "B-1", "four"], { env });
      expect(fourth.out).toMatch(/^queued f4: /);
      expect(hubCalls()).toHaveLength(1);
    },
    scaledWait(120_000),
  );

  it(
    "twenty entries and a slow hub: a drain stops within its budget, later ones file the rest in order, each once",
    async () => {
      for (let i = 1; i <= 20; i++) put(side.queue, entry(["note", "B-1", `step-${i}-done`]));
      // The calls, a tenth of the budget each at least, outlast it twice over.
      const budget = scaledWait(1_200);
      const first = await backlog(["list"], {
        env: { T_HUB_DELAY_MS: String(Math.ceil(budget / 10)), RISA_BACKLOG_DRAIN_BUDGET_MS: String(budget) },
      });
      expect(first.status, first.err).toBe(0);
      expect(first.err).toEqual(lineWith("filed", /\(f1[,)]/));
      // The drain stopped on its budget: some filed, the rest left for the next command.
      const left = unfiled(side.queue).length;
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(20);
      for (let i = 0; i < 10 && unfiled(side.queue).length; i++) expect((await list()).status).toBe(0);
      expect(entryFiles()).toEqual([]);
      const steps = [...notesOf("B-1").matchAll(/step-(\d+)-done/g)].map((m) => Number(m[1]));
      expect(steps).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    },
    scaledWait(300_000),
  );

  it(
    "a stale revision on every try or an old hub stops the drain, the entry kept unrefused, and a later drain files it",
    async () => {
      expect((await backlog(["note", "B-1", "kept"], { env: down })).out).toMatch(/^queued f1: /);
      setClock(T0 + 60);
      const stale = await backlog(["list"], { env: { T_HUB_STALE: "1" } });
      expect(stale.err).toEqual(lineWith("stopped", /\bf1\b/));
      const old = await backlog(["list"], { env: { T_HUB_OLD: "1" } });
      expect(old.status).toBe(69);
      expect(unfiled(side.queue).map((e) => e.n)).toEqual([1]);
      expect(refused(side.queue)).toEqual([]);
      expect((await list()).err).toEqual(lineWith("filed", "(f1)"));
      expect(notesOf("B-1")).toContain("kept");
    },
    scaledWait(120_000),
  );
});

describe("never queued", () => {
  it(
    "a hub on an older schema and a machine with no hub URL: the six exit 69 and queue nothing",
    async () => {
      const six = [
        ["add", "bug", "Fence post leans"],
        ["note", "B-1", "x"],
        ["set", "B-1", "status=dropped"],
        ["done", "B-1"],
        ["claim", "B-1", "--as", "prd/garden"],
        ["release", "B-1"],
      ];
      const old = await together(six.map((args) => ({ args, env: { T_HUB_OLD: "1" } })));
      for (const [i, args] of six.entries()) {
        expect(old[i].status, `old: ${args.join(" ")}: ${old[i].err}`).toBe(69);
        const none = await here(args, { RISA_HUB_URL: "" });
        expect(none.status, `no URL: ${args.join(" ")}: ${none.err}`).toBe(69);
      }
      expect(entryFiles()).toEqual([]);
      expect(clockNow()).toBe(T0);
    },
    scaledWait(180_000),
  );
});
