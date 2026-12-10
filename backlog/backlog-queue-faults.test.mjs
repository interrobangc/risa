// The filing queue (fleet-backlog slice 4) against a faulty hub: slow, lossy (a write stored,
// its answer lost), stale or on an older schema, injected into the command's process
// (test-hub-hook.mjs), on the fictional moved project of test-backlog-queue-fixture.mjs.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listMessages } from "../loops/messages.mjs";
import { scaledWait } from "../loops/test-support/test-limits.mjs";
import { runGroup } from "../loops/test-support/test-temp.mjs";
import { put, refused, unfiled } from "./backlog-queue.mjs";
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
} from "./test-backlog-queue-fixture.mjs";

useQueueFixture("backlog-queue-faults-");

describe("the six on a moved project", () => {
  it(
    "a write the hub stored but never answered is filed once, the next drain saying it was filed earlier",
    async () => {
      const lose = join(side.dir, "..", "lost");
      const r = await backlog(["add", "bug", "Moles under the lawn", "--prd", "garden"], {
        env: { T_HUB_LOSE: lose },
      });
      expect(r).toMatchObject({
        status: 0,
        out: expect.stringMatching(/^queued f1: .*\(filed when the hub is back\)$/),
      });
      expect(existsSync(lose)).toBe(true);
      setClock(T0 + 60);
      const next = await backlog(["list"]);
      expect(next.err).toBe("backlog: filed 1 queued (f1 earlier)");
      expect(hubItems().filter((/** @type {any} */ x) => x.title === "Moles under the lawn")).toHaveLength(1);
      expect(entryFiles()).toEqual([]);
    },
    scaledWait(120_000),
  );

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
        out: expect.stringMatching(/^queued f1: .*\(filed when the hub is back\)$/),
      });
      expect(existsSync(lose)).toBe(true);
      setClock(T0 + 60);
      expect((await backlog(["list"], { env: fresh })).err).toBe("backlog: filed 1 queued (f1 earlier)");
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
      const next = await backlog(["list"]);
      expect(next.err).toBe("backlog: filed 1 queued (f1 earlier)");
      expect(refused(side.queue)).toEqual([]);
      expect(entryFiles()).toEqual([]);
      expect(listMessages(side.box)).toEqual([]);
      expect(hubItems().find((/** @type {any} */ x) => x.id === "B-2").owner).toBe("prd/orchard");
    },
    scaledWait(120_000),
  );
});

describe("draining", () => {
  it(
    "three started against a hub slow to refuse all queue, one hub call in all; a fourth makes none",
    async () => {
      const env = { RISA_HUB_URL: DEAD_HUB, T_HUB_DELAY_MS: "3000", T_HUB_DOWN: "1" };
      const rs = await together(["one", "two", "three"].map((w) => ({ args: ["note", "B-1", w], env })));
      for (const r of rs) {
        expect(r.status, r.err).toBe(0);
        expect(r.out).toMatch(/^queued f\d: note B-1 \w+ \(filed when the hub is back\)$/);
        expect(r.err).not.toMatch(/locked/);
      }
      expect(hubCalls()).toHaveLength(1);
      const fourth = await backlog(["note", "B-1", "four"], { env });
      expect(fourth.out).toMatch(/^queued f4: .*\(filed when the hub is back\)$/);
      expect(hubCalls()).toHaveLength(1);
    },
    scaledWait(120_000),
  );

  it(
    "forty entries and a slow hub: a drain stops within its budget, later ones file the rest in order, each once",
    async () => {
      for (let i = 1; i <= 40; i++) put(side.queue, entry(["note", "B-1", `step-${i}-done`]));
      const first = await backlog(["list"], { env: { T_HUB_DELAY_MS: "1000" } });
      expect(first.status, first.err).toBe(0);
      expect(first.err).toMatch(/^backlog: filed \d+ queued \(f1[,)]/);
      // The drain stopped on its budget: some filed, the rest left for the next command.
      const left = unfiled(side.queue).length;
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(40);
      for (let i = 0; i < 10 && unfiled(side.queue).length; i++)
        expect((await backlog(["list"])).status).toBe(0);
      expect(entryFiles()).toEqual([]);
      const steps = [...notesOf("B-1").matchAll(/step-(\d+)-done/g)].map((m) => Number(m[1]));
      expect(steps).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    },
    scaledWait(300_000),
  );

  it(
    "a stale revision on every try or an old hub stops the drain, the entry kept unrefused, and a later drain files it",
    async () => {
      expect((await backlog(["note", "B-1", "kept"], { env: down })).out).toMatch(/^queued f1: /);
      setClock(T0 + 60);
      const stale = await backlog(["list"], { env: { T_HUB_STALE: "1" } });
      expect(stale.err).toMatch(/filing the queue stopped at f1/);
      const old = await backlog(["list"], { env: { T_HUB_OLD: "1" } });
      expect(old.status).toBe(69);
      expect(unfiled(side.queue).map((e) => e.n)).toEqual([1]);
      expect(refused(side.queue)).toEqual([]);
      expect((await backlog(["list"])).err).toBe("backlog: filed 1 queued (f1)");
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
      for (const env of [{ T_HUB_OLD: "1" }, { RISA_HUB_URL: "" }])
        for (const args of six) {
          const r = await backlog(args, { env });
          expect(r.status, `${JSON.stringify(env)} ${args.join(" ")}: ${r.err}`).toBe(69);
          expect(entryFiles()).toEqual([]);
        }
      expect(clockNow()).toBe(T0);
    },
    scaledWait(180_000),
  );
});

describe("a slow child", () => {
  it(
    "a command slower than a fixed wait is awaited to its own exit, not killed: exit 69, nothing queued (RISA-2038)",
    async () => {
      // RISA-2038's cause: each child was waited a fixed 120 s (runGroup's limit), whatever the
      // machine's load, and one slowed past it was killed, its status null. The same condition
      // on purpose: a hub slower than a fixed wait of 1 s.
      const env = { T_HUB_OLD: "1", T_HUB_DELAY_MS: "3000" };
      const args = ["set", "B-1", "status=dropped"];
      const fixed = runGroup("node", [BACKLOG, ...args], { cwd: side.dir, env: envOf(env), limit: 1 });
      expect({ status: fixed.status, signal: fixed.signal }).toEqual({ status: null, signal: "SIGKILL" });
      // Killed after its put: its entry stays behind, not this test's question.
      rmSync(side.queue, { recursive: true, force: true });
      const r = await backlog(args, { env });
      expect({ status: r.status, signal: r.signal }, r.err).toEqual({ status: 69, signal: null });
      expect(entryFiles()).toEqual([]);
    },
    scaledWait(60_000),
  );
});
