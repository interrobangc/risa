// Tests ./removal-hold.ts
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { processOf } from "../shared/processes.ts";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { processIdOf, readRecord, writeRecord } from "./record.ts";
import {
  holdFolder,
  lookIn,
  recordEnds,
  removalBars,
  launchRecorded,
  removalOf,
  whileLaunching,
} from "./removal-hold.ts";
import { claimPending } from "./start-claim.ts";

afterEach(() => void vi.unstubAllEnvs());

/** A process that runs, as a claim or a record names it, up since well before any other here where OLD. */
const up = (old = false) => {
  const pid = Number(spawnGroup("sleep", ["600"], { stdio: "ignore" }).pid);
  return { pid, started: new Date(Date.now() - (old ? 50_000 : 0)).toISOString() };
};
/** Waits until the killed PID is gone. */
const gone = (/** @type {number} */ pid) => {
  const until = Date.now() + 10_000;
  while (processOf(pid) && Date.now() < until)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
};
const made = () => {
  const root = testTempDir("removal-hold-");
  const [sessions, folder] = [join(root, "records"), join(root, "loops", "t")];
  for (const d of [sessions, folder]) mkdirSync(d, { recursive: true });
  return { sessions, folder, rm: up().pid };
};
/** NAME's start claimed by a wrapper that runs, for a session in AT. */
const starting = (/** @type {string} */ sessions, /** @type {string} */ name, /** @type {string} */ at) => {
  const { pid } = up();
  const none = undefined;
  expect(claimPending(sessions, name, pid, none, Date.now(), none, none, none, none, at)).toEqual({
    ok: true,
  });
  return pid;
};
const judgedAs = (/** @type {{ pid: number, started: string }} */ r) => ({
  process: processIdOf(r),
  pid: r.pid,
  opened: 0,
});

describe("the hold on a worktree that is removed (RISA-5882)", () => {
  it("is seen from anywhere in the worktree while its process runs, and from no other", () => {
    const { sessions, folder, rm } = made();
    expect(removalOf(sessions, folder)).toBeNull();
    expect(holdFolder(sessions, folder, rm)).toHaveProperty("file");
    expect(removalOf(sessions, join(folder, "docs"))).toContain(`(pid ${rm})`);
    // Gone, it is held all the same; its neighbour of a longer name isn't.
    rmSync(folder, { recursive: true });
    expect(removalOf(sessions, folder)).toContain(`(pid ${rm})`);
    expect(removalOf(sessions, `${folder}-2`)).toBeNull();
    process.kill(rm, "SIGKILL");
    gone(rm);
    expect(removalOf(sessions, folder)).toBeNull();
    expect(holdFolder(sessions, folder, up().pid)).toHaveProperty("file");
  });

  it("is one removal's, and another's only as handed over by the one that has it", () => {
    const { sessions, folder, rm } = made();
    const [side, stranger] = [up().pid, up().pid];
    expect(holdFolder(sessions, folder, side, rm)).toHaveProperty("why");
    const got = holdFolder(sessions, folder, rm);
    expect(holdFolder(sessions, folder, side)).toHaveProperty("why");
    expect(holdFolder(sessions, folder, side, stranger)).toHaveProperty("why");
    expect(holdFolder(sessions, folder, side, rm)).toEqual(got);
    expect(removalOf(sessions, folder)).toContain(`(pid ${side})`);
  });

  it("bars no rotation's fresh session, whose old one has ended, as it gives way to that; any other start it does", () => {
    const { sessions, folder, rm } = made();
    holdFolder(sessions, folder, rm);
    writeRecord(sessions, "prd-t", { ...up(true), dir: folder });
    expect(removalBars(sessions, "prd-t", folder)).toContain(`(pid ${rm})`);
    writeRecord(sessions, "prd-t", { rotating: "true" });
    // The removal finds the mark and gives way.
    expect(lookIn(sessions, { folder, began: rm, first: true })).toEqual({ why: "prd-t is being rotated" });
    expect(removalBars(sessions, "prd-t", folder, "prd-t")).toBeNull();
    // Marked or not, any other start of the name is told: the rotation may be giving up on this very hold.
    for (const rotates of [undefined, "prd-u"])
      expect(removalBars(sessions, "prd-t", folder, rotates)).toContain(`(pid ${rm})`);
    // A mark too old for the removal to go by.
    writeRecord(sessions, "prd-t", { rotating: "true", rotatingAt: new Date(0).toISOString() });
    expect(removalBars(sessions, "prd-t", folder, "prd-t")).toContain(`(pid ${rm})`);
  });
});

describe("what stands in a worktree held for its removal", () => {
  it("keeps it for a start of any name that opens there, and for none elsewhere", () => {
    const { sessions, folder, rm } = made();
    starting(sessions, "side-elsewhere", `${folder}-2`);
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ up: [], recorded: false });
    const pid = starting(sessions, "side-job", folder);
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ why: `side-job is starting (pid ${pid})` });
  });

  it("keeps it for a Codex session whose start was cut off before its record was written (RISA-5990)", () => {
    const { sessions, folder, rm } = made();
    const files = join(sessions, ".headless");
    mkdirSync(files);
    const driver = (/** @type {string} */ name) => {
      const spec = join(files, `${name}.codex.spec.json`);
      writeFileSync(spec, JSON.stringify({ env: {} }));
      const held = ["-e", "setInterval(() => {}, 1000)", spec];
      return Number(spawnGroup(process.execPath, held, { stdio: "ignore" }).pid);
    };
    // Its launch's claim, that process gone and no record written, is all that names this one (RISA-6030).
    const door = new URL("./removal-hold.ts", import.meta.url).href;
    const launch = `import { whileLaunching } from ${JSON.stringify(door)};
      const [sessions, folder] = process.argv.slice(1);
      whileLaunching(sessions, "side-job", folder, () => {});`;
    const launched = [`--input-type=module`, "-e", launch, sessions, folder];
    expect(runGroup(process.execPath, launched, { encoding: "utf8" })).toMatchObject({ status: 0 });
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ up: [], recorded: false });
    const pid = driver("side-job");
    // No thread named yet, it may be one all the same.
    expect(lookIn(sessions, { folder, began: rm })).toEqual({
      why: expect.stringContaining("side-job may run with no record"),
    });
    writeFileSync(join(files, "side-job.codex.state.json"), JSON.stringify({ pid, threadId: "th-1" }));
    const why = `side-job runs with no record of it, its start cut off (pid ${pid})`;
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ why });
    expect(lookIn(sessions, { folder, began: rm, own: pid })).toHaveProperty("up");
    // A former session's record isn't its; its own is.
    writeRecord(sessions, "side-job", { pid: 999_999, started: new Date(0).toISOString(), dir: folder });
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ why });
    // Nor one of a session that had the pid before it.
    writeRecord(sessions, "side-job", { pid });
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ why });
    const started = new Date(processOf(pid)?.startedMs ?? 0).toISOString();
    writeRecord(sessions, "side-job", { started });
    expect(lookIn(sessions, { folder, began: rm })).not.toEqual({ why });
    // A start whose wrapper was killed before its launch claimed anything names one too.
    const wrapper = starting(sessions, "side-cut", folder);
    process.kill(wrapper, "SIGKILL");
    gone(wrapper);
    const cut = driver("side-cut");
    writeFileSync(join(files, "side-cut.codex.state.json"), JSON.stringify({ pid: cut, threadId: "th-3" }));
    expect(lookIn(sessions, { folder, began: rm })).toEqual({
      why: `side-cut runs with no record of it, its start cut off (pid ${cut})`,
    });
    rmSync(join(sessions, "side-cut.pending"));
    // The worktree's own session is known by its name alone, its claim let go.
    const own = driver("prd-t");
    writeFileSync(join(files, "prd-t.codex.state.json"), JSON.stringify({ pid: own, threadId: "th-2" }));
    expect(lookIn(sessions, { folder, names: ["prd-t"], began: rm })).toEqual({
      why: `prd-t runs with no record of it, its start cut off (pid ${own})`,
    });
  });

  it("keeps it for a launch that outlives its start, which gives way to a removal already there (RISA-5990)", () => {
    const { sessions, folder, rm } = made();
    const found = whileLaunching(sessions, "prd-t", folder, () => lookIn(sessions, { folder, began: rm }));
    expect(found).toEqual({ why: `prd-t is starting (pid ${process.pid})` });
    launchRecorded(sessions, "prd-t", folder);
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ up: [], recorded: false });
    holdFolder(sessions, folder, rm);
    const run = vi.fn();
    expect(() => whileLaunching(sessions, "prd-t", folder, run)).toThrow(`(pid ${rm})`);
    expect(run).not.toHaveBeenCalled();
    // It started nothing, so it leaves no claim; a former launch's, here or elsewhere, is as it was (RISA-6028).
    const claims = () => readdirSync(sessions).filter((f) => f.endsWith(".launching"));
    expect(claims()).toEqual([]);
    const far = `${folder}-2`;
    mkdirSync(far);
    const former = { pid: 999_999, started: new Date(0).toISOString(), dir: far };
    writeFileSync(join(sessions, "prd-t.999999-0.launching"), JSON.stringify(former));
    expect(() => whileLaunching(sessions, "prd-t", folder, run)).toThrow(`(pid ${rm})`);
    expect(claims()).toEqual(["prd-t.999999-0.launching"]);
    // Nor does one that goes on touch it, nor the record it leads to, while that folder is there.
    rmSync(join(sessions, "t.removing"));
    whileLaunching(sessions, "prd-t", folder, () => expect(claims()).toHaveLength(2));
    // A record whose folder isn't known says nothing of any claim.
    launchRecorded(sessions, "prd-t", undefined);
    expect(claims()).toHaveLength(2);
    // Another session's claim that can't be read is no bar.
    mkdirSync(join(sessions, "prd-u.999999-0.launching"));
    launchRecorded(sessions, "prd-t", folder);
    // Launches that fail leave one claim between them, not one each.
    const failed = { ...former, dir: folder };
    writeFileSync(join(sessions, "prd-t.999998-0.launching"), JSON.stringify(failed));
    whileLaunching(sessions, "prd-t", folder, () => expect(claims()).toHaveLength(3));
    launchRecorded(sessions, "prd-t", folder);
    rmSync(join(sessions, "prd-u.999999-0.launching"), { recursive: true });
    expect(claims()).toEqual(["prd-t.999999-0.launching"]);
    rmSync(far, { recursive: true });
    launchRecorded(sessions, "prd-t", folder);
    expect(claims()).toEqual([]);
    // Another launch of the name that runs.
    const { pid, started } = up();
    const running = join(sessions, `prd-t.${pid}-1.launching`);
    writeFileSync(running, JSON.stringify({ pid, started, dir: folder }));
    expect(() => whileLaunching(sessions, "prd-t", folder, run)).toThrow(`(pid ${pid})`);
    expect(claims()).toHaveLength(1);
    rmSync(running);
    // One of this very process is no other's.
    const mine = { pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString() };
    writeFileSync(
      join(sessions, `prd-t.${process.pid}-1.launching`),
      JSON.stringify({ ...mine, dir: folder }),
    );
    whileLaunching(sessions, "prd-t", folder, () => expect(claims()).toHaveLength(1));
    launchRecorded(sessions, "prd-t", folder);
    expect(run).not.toHaveBeenCalled();
    holdFolder(sessions, folder, rm);
    // A hand-over's, its old session ended, goes on past the hold, as the removal gives way to its mark.
    writeRecord(sessions, "prd-t", { ...up(true), dir: folder, rotating: "true" });
    vi.stubEnv("RISA_ROTATES", "prd-t");
    whileLaunching(sessions, "prd-t", folder, run);
    expect(run).toHaveBeenCalledOnce();
  });

  it("keeps it for a session being rotated, whoever asks", () => {
    const { sessions, folder, rm } = made();
    const was = up(true);
    writeRecord(sessions, "prd-t", { ...was, dir: folder, rotating: "true" });
    for (const judged of [undefined, new Map([["prd-t", judgedAs(was)]])])
      expect(lookIn(sessions, { folder, began: rm, judged })).toEqual({ why: "prd-t is being rotated" });
  });

  it("keeps it for one that came up since the removal began, its launch long before, but the one that asked", () => {
    const { sessions, folder } = made();
    const s = up(true);
    const rm = up().pid;
    writeRecord(sessions, "prd-t", { ...s, dir: folder });
    expect(lookIn(sessions, { folder, began: rm })).toMatchObject({
      up: [expect.stringContaining("prd-t:")],
    });
    writeRecord(sessions, "prd-t", { opened: new Date().toISOString() });
    expect(lookIn(sessions, { folder, began: rm })).toEqual({ why: `prd-t has just started (pid ${s.pid})` });
    expect(lookIn(sessions, { folder, began: rm, own: s.pid })).toHaveProperty("up");
  });

  it("takes one just published for no dead one, though nothing lists it yet, but on the look before who asked is known", () => {
    const { sessions, folder, rm } = made();
    const fresh = { headless: true, bgId: "ab12cd34", pid: 999_999, started: new Date(0).toISOString() };
    writeRecord(sessions, "slice-t-1", { ...fresh, dir: folder, opened: true });
    expect(lookIn(sessions, { folder, began: rm })).toHaveProperty("why");
    expect(lookIn(sessions, { folder, began: rm, known: [] })).toHaveProperty("why");
    // Nor for the one judged, whose name it took.
    const judged = new Map([["slice-t-1", { process: "before.1", pid: 1, opened: 0 }]]);
    expect(lookIn(sessions, { folder, began: rm, first: true, judged })).toHaveProperty("why");
  });

  it("finds one that its end didn't stop, its service listing it only later", () => {
    const { sessions, folder, rm } = made();
    const back = up(true);
    const row = { id: "ab12cd34", pid: back.pid, kind: "background", startedAt: Date.parse(back.started) };
    const stub = join(sessions, "claude-stub");
    writeFileSync(stub, `#!/bin/sh\n[ "$1" != agents ] || echo '${JSON.stringify([row])}'\n`, {
      mode: 0o755,
    });
    vi.stubEnv("RISA_CLAUDE_BIN", stub);
    const was = { headless: true, bgId: row.id, pid: 999_999, started: back.started, dir: folder };
    // Whoever ended it meanwhile recorded that, or nobody did.
    for (const ended of [undefined, new Date().toISOString()]) {
      writeRecord(sessions, "prd-t", { ...was, ended });
      expect(lookIn(sessions, { folder, began: rm, known: [], sure: true })).toEqual({
        why: `prd-t has another session since (pid ${back.pid})`,
      });
    }
  });

  it("keeps it for the one judged where a prompt has opened it again since, its process the same", () => {
    const { sessions, folder, rm } = made();
    const s = up(true);
    const at = (/** @type {number} */ ago) => new Date(Date.now() - ago).toISOString();
    const file = join(sessions, "prd-t.json");
    const opened = (/** @type {string} */ time) =>
      writeFileSync(file, JSON.stringify({ ...s, dir: folder, opened: time }));
    const was = at(40_000);
    const judged = new Map([["prd-t", { ...judgedAs(s), opened: Date.parse(was) }]]);
    opened(was);
    expect(lookIn(sessions, { folder, began: rm, judged })).toMatchObject({ up: [expect.any(String)] });
    // Before the removal began, and since.
    for (const time of [at(30_000), at(0)]) {
      opened(time);
      expect(lookIn(sessions, { folder, began: rm, judged })).toHaveProperty("why");
    }
  });

  it("takes a start whose claim can't be read for no absent one", () => {
    const { sessions, folder, rm } = made();
    mkdirSync(join(sessions, "prd-t.pending"));
    expect(() => lookIn(sessions, { folder, began: rm })).toThrow("prd-t.pending can't be read");
  });

  it("records the ends of those it ended, none over one that has ended, and tells of one back as another process", () => {
    const { sessions, folder } = made();
    const ended = new Date(0).toISOString();
    const [t, u, back] = [up(true), up(true), up(true)];
    writeRecord(sessions, "prd-t", { ...t, dir: folder });
    writeRecord(sessions, "prd-u", { ...u, dir: folder, ended });
    const all = [`prd-t:${processIdOf(t)}`, `prd-u:${processIdOf(u)}`, "prd-none:1.1"];
    expect(recordEnds(sessions, all)).toBeNull();
    expect(readRecord(sessions, "prd-t")?.ended).toBeTruthy();
    expect(readRecord(sessions, "prd-u")?.ended).toBe(ended);
    expect(readRecord(sessions, "prd-none")).toBeNull();
    writeRecord(sessions, "prd-t", { ...back, ended: undefined });
    expect(recordEnds(sessions, all)).toBe("prd-t");
    expect(readRecord(sessions, "prd-t")?.ended).toBeUndefined();
  });

  it("lets go only the very process that was judged, however old another is", () => {
    const { sessions, folder, rm } = made();
    const [was, other] = [up(true), up(true)];
    const look = (/** @type {any} */ judged) =>
      lookIn(sessions, { folder, began: rm, judged: new Map([["prd-t", judged]]) });
    writeRecord(sessions, "prd-t", { ...was, dir: folder });
    expect(look(judgedAs(was))).toEqual({ up: [`prd-t:${processIdOf(was)}:${was.pid}`], recorded: true });
    writeRecord(sessions, "prd-t", other);
    // The last: judged under a pid its program's service has moved it from.
    for (const judged of [judgedAs(was), null, { ...judgedAs(other), pid: was.pid }])
      expect(look(judged)).toEqual({ why: `prd-t has another session since (pid ${other.pid})` });
    writeFileSync(join(sessions, "prd-t.json"), "{");
    expect(lookIn(sessions, { folder, names: ["prd-t"], began: rm, judged: new Map() })).toHaveProperty(
      "why",
    );
  });

  it("finds on a second look one that a first took for gone", () => {
    const { sessions, folder, rm } = made();
    const [old, back] = [up(true), up(true)];
    writeRecord(sessions, "prd-t", { ...old, pid: 999_999, dir: folder });
    const first = lookIn(sessions, { folder, began: rm });
    expect(first).toEqual({ up: [], recorded: true });
    writeRecord(sessions, "prd-t", back);
    expect(lookIn(sessions, { folder, began: rm, known: [] })).toHaveProperty("why");
    const known = [`prd-t:${processIdOf(back)}:${back.pid}`];
    expect(lookIn(sessions, { folder, began: rm, known })).toEqual({ up: known, recorded: true });
  });

  it("goes with a close only while that holds the session's start", () => {
    const { sessions, folder, rm } = made();
    const s = up();
    writeRecord(sessions, "prd-t", { ...s, dir: folder });
    const names = ["prd-t"];
    const closer = up().pid;
    expect(lookIn(sessions, { folder, names, began: rm, closer })).toHaveProperty("why");
    expect(
      claimPending(sessions, "prd-t", closer, undefined, Date.now(), undefined, undefined, s.pid),
    ).toEqual({ ok: true });
    expect(lookIn(sessions, { folder, names, began: rm, closer })).toHaveProperty("up");
    expect(lookIn(sessions, { folder, names, began: rm })).toHaveProperty("why");
    const claim = join(sessions, "prd-t.pending");
    expect([existsSync(claim), JSON.parse(readFileSync(claim, "utf8")).pid]).toEqual([true, closer]);
  });
});
