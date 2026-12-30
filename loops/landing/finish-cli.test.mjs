// pnpm prd finish (finish.ts) against a throwaway repo and .loops (test-support/finish-fixture.ts).
// The cases run in turn on one checkout. Every node start is seconds on a busy Mac, so only what a
// case tests is one: the backlog's rows are read and seeded in-process, and the starts share a
// compile cache (RISA-4580).
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { add, addRow, parse, render, rowsOf, withRows } from "../test-support/backlog-text.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import {
  PLAN,
  buildFinishRepo,
  filedFor as filedIn,
  finishEnv,
  git,
  landedTopic as landIn,
  recordSession,
  scaledSecs,
  startSession,
} from "../test-support/finish-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

// The hook limit follows the load as this file starts, not only as the run did.
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
const compileCache = useCompileCache();

const TOPICS = ["doc", "code", "dirty", "late"];

let root, main, loops, state, env;
/** @type {(() => void)[]} */
const stops = [];
const run = (cmd, args) => runGroup(cmd, args, { cwd: main, encoding: "utf8", env, limit: scaledSecs(120) });
const node = (script, args) => run(process.execPath, [join(main, script), ...args]);
const finish = (args) => node(join("loops/landing", "finish.ts"), args);
const dispatch = (args) => node("loops/dispatch.mjs", args);
const rm = (topic) => run("bash", [join(main, "loops/commands/rm.sh"), topic]);
const reportedKeys = () => {
  try {
    return JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8")).finish?.reported ?? [];
  } catch {
    return [];
  }
};
const filedFor = (topic) => filedIn(root, topic);
// The tracker as its tool reads it, without a node start: the fixture's config is the one these
// modules load here too (test-env.mjs), so the ids match.
const tracker = () => parse(readFileSync(join(main, "plans/backlog.md"), "utf8"));
const flagsOf = (topic) => rowsOf(tracker().preamble).find((r) => r.topic === topic).flags;
const landedTopic = (topic, tail) => landIn(root, topic, tail, String(TOPICS.indexOf(topic) + 1 || topic));

beforeAll(async () => {
  root = realpathSync(tempDir("finish-test-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  state = join(root, "state");
  buildFinishRepo(root, TOPICS);
  env = finishEnv(root, compileCache(root));

  landedTopic("doc", { "docs/notes.md": "# Notes\n" });
  landedTopic("code", { "tail.mjs": "export {};\n" });
  landedTopic("dirty", { "docs/more.md": "# More\n" });
  writeFileSync(join(loops, "dirty", "wip.txt"), "not committed\n");
  // doc's session is ended below; the others' are only read.
  const onFinished = (fn) => stops.push(fn);
  await Promise.all([
    startSession(root, "doc", env, onFinished),
    ...["code", "dirty"].map((t) => recordSession(root, t, env, onFinished)),
  ]);
});

afterAll(() => {
  for (const stop of stops) stop();
  removeTemp(root);
});

describe("prd finish", () => {
  it("--dry-run prints the decision and changes nothing", () => {
    const r = finish(["doc", "--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^finish doc: act: /);
    expect(r.stdout).toContain("end: prd-doc");
    expect(existsSync(join(loops, "doc"))).toBe(true);
    expect(existsSync(join(state, "term-prd-doc"))).toBe(false);
    expect(filedFor()).toEqual([]);
  });

  it("waits, said as any decision is, where git can't list the worktrees (RISA-5585)", () => {
    const bin = join(root, "no-list");
    mkdirSync(bin);
    const real = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *"worktree list"*) exit 128 ;; esac\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    const args = [join(main, "loops/landing/finish.ts"), "doc", "--json"];
    const r = runGroup(process.execPath, args, {
      ...{ cwd: main, encoding: "utf8", limit: scaledSecs(120) },
      env: { ...env, PATH: `${bin}:${env.PATH}` },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ decision: { kind: "wait", topic: "doc" } });
    expect(existsSync(join(loops, "doc"))).toBe(true);
  });

  it("keeps a topic whose session is starting as its worktree would go, and files no report (RISA-5882)", () => {
    landedTopic("late", { "docs/late.md": "# Late\n" });
    const claim = join(loops, ".sessions", "prd-late.pending");
    const { pid } = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    const up = JSON.stringify({ pid, started: new Date().toISOString() });
    writeFileSync(claim, up);
    const r = finish(["late"]);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toMatch(/finish late: kept it, nothing ended: prd-late is starting, or/);
    expect(existsSync(join(loops, "late"))).toBe(true);
    expect(filedFor("late")).toEqual([]);
    rmSync(claim);
    expect(rm("late").status).toBe(0);
  });

  it("ends an idle session of a topic landed with a docs tail, removes its worktree and slot, marks it done, files one report", () => {
    const r = finish(["doc"]);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(existsSync(join(state, "term-prd-doc"))).toBe(true);
    expect(existsSync(join(loops, "doc"))).toBe(false);
    expect(existsSync(join(loops, ".slots", "1"))).toBe(false);
    expect(flagsOf("doc")).toEqual(["done"]);
    expect(git(main, "branch", "--list", "prd/doc")).toBe("");
    const reports = filedFor("doc");
    expect(reports).toHaveLength(1);
    expect(JSON.stringify(reports[0])).toMatch(/ended prd-doc; removed doc/);
    expect(JSON.stringify(reports[0])).toContain("Marked doc done in the PRD registry");
  });

  it.each([
    ["code", "a code commit past the landing", /aren't Markdown only/],
    ["dirty", "an uncommitted file", /uncommitted changes/],
  ])("keeps %s (%s): ends nothing, keeps worktree and branch, files one report naming why", (t, _, why) => {
    const r = finish([t]);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toMatch(why);
    expect(existsSync(join(state, `term-prd-${t}`))).toBe(false);
    expect(existsSync(join(loops, t))).toBe(true);
    expect(git(main, "branch", "--list", `prd/${t}`)).not.toBe("");
    expect(flagsOf(t)).toEqual([]);
    const reports = filedFor(t);
    expect(reports).toHaveLength(1);
    expect(JSON.stringify(reports[0])).toMatch(why);
  });

  it("reports an unchanged code tail once however often it runs, again at a new tip", () => {
    const tip = () => git(main, "rev-parse", "prd/code");
    expect(reportedKeys()).toContain(`code\tcode\t${tip()}`);
    const again = finish(["code"]);
    expect(again.status, `${again.stdout}\n${again.stderr}`).toBe(0);
    expect(again.stdout).toMatch(/reported already/);
    expect(filedFor("code")).toHaveLength(1);

    const dir = join(loops, "code");
    writeFileSync(join(dir, "more.mjs"), "export {};\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feat(code): more");
    const moved = finish(["code"]);
    expect(moved.status, `${moved.stdout}\n${moved.stderr}`).toBe(0);
    expect(moved.stdout).toMatch(/aren't Markdown only/);
    expect(filedFor("code")).toHaveLength(2);
    expect(reportedKeys()).toContain(`code\tcode\t${tip()}`);
  });

  // The dispatcher reads the keys the cases above filed: code's and dirty's reports aren't filed again.
  it("a dispatcher tick on the same tips files none", () => {
    const tick = dispatch(["--once"]);
    expect(tick.status, `${tick.stdout}\n${tick.stderr}`).toBe(0);
    expect(tick.stdout).not.toMatch(/finish: /);
    expect(filedFor("code")).toHaveLength(2);
    expect(filedFor("dirty")).toHaveLength(1);
  });
});

// RISA-1293: a done topic's in-progress items land (rm's close-out sweep, prd sweep).
describe("the close-out sweep", () => {
  const backlog = (...args) => node("loops/commands/backlog-front.ts", args);
  const item = (id) => tracker().items.find((i) => i.id === id);
  const ids = {};

  beforeAll(() => {
    writeFileSync(join(main, "plans/swp-plan.md"), PLAN);
    writeFileSync(join(main, "plans/tri-plan.md"), PLAN);
    writeFileSync(join(main, "plans/sl-plan.md"), `${PLAN}| 2 | 2 | not started | |\n`);
    const b = tracker();
    const topics = ["swp", "tri", "sl", "elsewhere"];
    b.preamble = withRows(
      b.preamble,
      topics.reduce((rows, t) => addRow(rows, t, []), rowsOf(b.preamble)),
    );
    /** Files an item of PRD with STATUS, returning its id. */
    const addItem = (prd, status, title) =>
      add(b, { type: "bug", title, prd, status, by: "Test", date: "2026-12-01" }).id;
    ids.swp = addItem("swp", "in-progress", "Close-out sweeps this half-done fix");
    ids.other = addItem("elsewhere", "in-progress", "Another topic keeps its own work going");
    ids.triIp = addItem("tri", "in-progress", "Tri topic work underway at close");
    ids.triT = addItem("tri", "inbox", "Tri topic work not started yet");
    ids.sl = addItem("sl", "in-progress", "Slice-left topic work still running");
    writeFileSync(join(main, "plans/backlog.md"), render(b));
    git(main, "add", "plans");
    git(main, "commit", "-q", "-m", "chore: close-out plans, rows and items");
    for (const t of ["swp", "tri", "sl"]) landedTopic(t, { [`docs/${t}.md`]: `# ${t}\n` });
  });

  it("finish --dry-run sweeps nothing", () => {
    const r = finish(["swp", "--dry-run", "--json"]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).decision).toMatchObject({ kind: "act", end: [], rm: true });
    expect(item(ids.swp).status).toBe("in-progress");
    expect(existsSync(join(loops, "swp"))).toBe(true);
  });

  it("prd sweep on a topic with no in-progress item prints swept: none and commits nothing", () => {
    const head = git(main, "rev-parse", "HEAD");
    const r = backlog("prd", "sweep", "doc");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("swept: none");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
  });

  it("finish lands a done topic's in-progress item with the close-out note and marks the topic done; another topic's is left alone", () => {
    const r = finish(["swp"]);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toContain(
      `Close-out: no slice of swp is left, so its in-progress items landed: ${ids.swp}`,
    );
    const it = item(ids.swp);
    expect(it.status).toBe("landed");
    expect(it.notes).toMatch(/Close-out \(\d{4}-\d\d-\d\d, [^)]+\): its topic is done\./);
    expect(flagsOf("swp")).toEqual(["done"]);
    expect(existsSync(join(loops, "swp"))).toBe(false);
    expect(item(ids.other).status).toBe("in-progress");
  });

  it("with an inbox item as well, the in-progress one is swept and the topic stays open naming the inbox one", () => {
    const d = finish(["tri"]);
    expect(d.status, d.stderr).toBe(0);
    expect(d.stdout).toMatch(new RegExp(`^finish tri: running: .*: ${ids.triT} aren't landed yet`));
    expect(d.stdout).not.toContain(ids.triIp);
    expect(item(ids.triIp).status).toBe("in-progress");

    const r = rm("tri");
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain(
      `Close-out: no slice of tri is left, so its in-progress items landed: ${ids.triIp}`,
    );
    expect(r.stdout).toContain(`Not marking tri done: ${ids.triT} aren't landed yet`);
    expect(item(ids.triIp).status).toBe("landed");
    expect(item(ids.triT).status).toBe("inbox");
    expect(flagsOf("tri")).toEqual([]);
    expect(existsSync(join(loops, "tri"))).toBe(true);
  });

  it("with a slice left, nothing is swept", () => {
    const r = finish(["sl"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^finish sl: running: /);
    const closed = rm("sl");
    expect(closed.status).not.toBe(0);
    expect(closed.stdout).toContain("Not marking sl done: slices 2 are still to run");
    expect(closed.stdout).not.toMatch(/Close-out/);
    expect(item(ids.sl).status).toBe("in-progress");
    expect(flagsOf("sl")).toEqual([]);
  });
});
