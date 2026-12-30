// Tests ./removal-hold.ts
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { processOf } from "../shared/processes.ts";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { processIdOf, writeRecord } from "./record.ts";
import { holdFolder, lookIn, removalOf } from "./removal-hold.ts";
import { claimPending } from "./start-claim.ts";

/** A process that runs, as a claim or a record names it, up since well before any other here where OLD. */
const up = (old = false) => {
  const pid = Number(spawnGroup("sleep", ["600"], { stdio: "ignore" }).pid);
  return { pid, started: new Date(Date.now() - (old ? 50_000 : 0)).toISOString() };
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
    const until = Date.now() + 10_000;
    while (processOf(rm) && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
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
});

describe("what stands in a worktree held for its removal", () => {
  it("keeps it for a start of any name that opens there, and for none elsewhere", () => {
    const { sessions, folder, rm } = made();
    starting(sessions, "side-elsewhere", `${folder}-2`);
    expect(lookIn(sessions, { folder, since: rm })).toEqual({ up: [], recorded: false });
    const pid = starting(sessions, "side-job", folder);
    expect(lookIn(sessions, { folder, since: rm })).toEqual({ why: `side-job is starting (pid ${pid})` });
  });

  it("keeps it for a session being rotated, whoever asks", () => {
    const { sessions, folder, rm } = made();
    const was = up(true);
    writeRecord(sessions, "prd-t", { ...was, dir: folder, rotating: "true" });
    for (const judged of [undefined, new Map([["prd-t", judgedAs(was)]])])
      expect(lookIn(sessions, { folder, since: rm, judged })).toEqual({ why: "prd-t is being rotated" });
  });

  it("keeps it for one that came up since the removal began, its launch long before, but the one that asked", () => {
    const { sessions, folder } = made();
    const s = up(true);
    const rm = up().pid;
    writeRecord(sessions, "prd-t", { ...s, dir: folder });
    expect(lookIn(sessions, { folder, since: rm })).toMatchObject({
      up: [expect.stringContaining("prd-t:")],
    });
    writeRecord(sessions, "prd-t", { opened: new Date().toISOString() });
    expect(lookIn(sessions, { folder, since: rm })).toEqual({ why: `prd-t has just started (pid ${s.pid})` });
    expect(lookIn(sessions, { folder, since: rm, own: s.pid })).toHaveProperty("up");
  });

  it("lets go only the very process that was judged, however old another is", () => {
    const { sessions, folder, rm } = made();
    const [was, other] = [up(true), up(true)];
    const look = (/** @type {any} */ judged) =>
      lookIn(sessions, { folder, since: rm, judged: new Map([["prd-t", judged]]) });
    writeRecord(sessions, "prd-t", { ...was, dir: folder });
    expect(look(judgedAs(was))).toEqual({ up: [`prd-t:${processIdOf(was)}:${was.pid}`], recorded: true });
    writeRecord(sessions, "prd-t", other);
    // The last: judged under a pid its program's service has moved it from.
    for (const judged of [judgedAs(was), null, { ...judgedAs(other), pid: was.pid }])
      expect(look(judged)).toEqual({ why: `prd-t has another session since (pid ${other.pid})` });
    writeFileSync(join(sessions, "prd-t.json"), "{");
    expect(lookIn(sessions, { folder, names: ["prd-t"], since: rm, judged: new Map() })).toHaveProperty(
      "why",
    );
  });

  it("finds on a second look one that a first took for gone", () => {
    const { sessions, folder, rm } = made();
    const [old, back] = [up(true), up(true)];
    writeRecord(sessions, "prd-t", { ...old, pid: 999_999, dir: folder });
    const first = lookIn(sessions, { folder, since: rm });
    expect(first).toEqual({ up: [], recorded: true });
    writeRecord(sessions, "prd-t", back);
    expect(lookIn(sessions, { folder, since: rm, known: [] })).toHaveProperty("why");
    const known = [`prd-t:${processIdOf(back)}:${back.pid}`];
    expect(lookIn(sessions, { folder, since: rm, known })).toEqual({ up: known, recorded: true });
  });

  it("goes with a close only while that holds the session's start", () => {
    const { sessions, folder, rm } = made();
    const s = up();
    writeRecord(sessions, "prd-t", { ...s, dir: folder });
    const names = ["prd-t"];
    const closer = up().pid;
    expect(lookIn(sessions, { folder, names, since: rm, closer })).toHaveProperty("why");
    expect(
      claimPending(sessions, "prd-t", closer, undefined, Date.now(), undefined, undefined, s.pid),
    ).toEqual({ ok: true });
    expect(lookIn(sessions, { folder, names, since: rm, closer })).toHaveProperty("up");
    expect(lookIn(sessions, { folder, names, since: rm })).toHaveProperty("why");
    const claim = join(sessions, "prd-t.pending");
    expect([existsSync(claim), JSON.parse(readFileSync(claim, "utf8")).pid]).toEqual([true, closer]);
  });
});
