// The notice board: the store (notices.ts) against throwaway directories, and
// `pnpm prd notice | notices` plus the lines gated commands print, through
// the front door in a throwaway main checkout (scripts copied in, a worktree in its
// .loops). Nothing reads or writes the real .loops.
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_TEXT } from "./ask-record.ts";
import {
  createNotice,
  gateLines,
  listNotices,
  NoticeError,
  sessionGateLines,
  statusPart,
  withdrawNotice,
} from "./notices.ts";
import { raiseSeq, readSeq } from "../shared/folder-seq.ts";
import { toolCmd } from "../config/config.ts";
import "../test-support/config-fixture.mjs";
import { sayModules } from "../test-support/test-backlog-files.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
/** A plan's move notice with its (fictional) file names filled in: 231 characters. */
const MOVE_NOTICE =
  "moving sample/orders/dispatch-queue.mjs, sample/orders/dispatch-lease.mjs and " +
  "sample/orders/dispatch-board.mjs to sample/dispatch/: rebase onto prd/sample-dispatch " +
  "before you edit them, then sync it; imports are rewritten in place.";

let root;
beforeAll(() => {
  root = realpathSync(tempDir("notices-"));
});
afterAll(() => {
  // An unreadable board left by a test would stop the removal.
  for (const d of readdirSync(root)) chmodSync(join(root, d), 0o755);
  removeTemp(root);
});
const fresh = () => mkdtempSync(join(root, "board-"));

describe("the notice store", () => {
  it("never gives two creates the same id, even after the first expired and was pruned", () => {
    const dir = fresh();
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(createNotice(dir, { text: `n ${i}`, now: NOW }).id);
    expect(new Set(ids).size).toBe(5);
    const short = createNotice(dir, { text: "short", minutes: 1, now: NOW });
    listNotices(dir, { now: NOW + 2 * MIN });
    const next = createNotice(dir, { text: "later", now: NOW + 2 * MIN });
    expect(next.id).not.toBe(short.id);
    expect([...ids, short.id]).not.toContain(next.id);
  });

  it("keeps the high-water mark at the higher id when a lower raise lands last, so ids are never reused", () => {
    const dir = fresh();
    // Two creates posted together: n2's raise finishes first, then n1's lands
    // late (the check-then-rename used to leave .seq at 1 here).
    const n1 = createNotice(dir, { text: "one", minutes: 1, now: NOW });
    const n2 = createNotice(dir, { text: "two", minutes: 1, now: NOW });
    expect([n1.id, n2.id]).toEqual(["n1", "n2"]);
    raiseSeq(dir, 1);
    expect(readSeq(dir)).toBe(2);
    // Both expire and are pruned: the next post still gets a new id.
    expect(listNotices(dir, { now: NOW + 2 * MIN })).toEqual([]);
    expect(createNotice(dir, { text: "three", now: NOW + 2 * MIN }).id).toBe("n3");
    expect(readSeq(dir)).toBe(3);
  });

  it("takes the next id when another create holds the one it wanted", () => {
    const dir = fresh();
    writeFileSync(
      join(dir, "n1.json"),
      JSON.stringify({
        id: "n1",
        text: "x",
        postedAt: new Date(NOW).toISOString(),
        expiresAt: new Date(NOW + MIN).toISOString(),
      }),
    );
    expect(createNotice(dir, { text: "mine", now: NOW }).id).toBe("n2");
  });

  it("lists a notice as release v0.41.0 wrote it, and writes the same fields", () => {
    const dir = fresh();
    const old = {
      id: "n4",
      session: "prd-oven",
      topic: "oven",
      text: "The oven is hot",
      postedAt: new Date(NOW).toISOString(),
      expiresAt: new Date(NOW + MIN).toISOString(),
    };
    writeFileSync(join(dir, "n4.json"), `${JSON.stringify(old, null, 2)}\n`);
    expect(listNotices(dir, { now: NOW })).toEqual([old]);
    const mine = createNotice(dir, {
      text: old.text,
      session: "prd-oven",
      topic: "oven",
      minutes: 1,
      now: NOW,
    });
    expect(JSON.parse(readFileSync(join(dir, `${mine.id}.json`), "utf8"))).toEqual({ ...old, id: "n5" });
  });

  it("lists the live ones oldest first, and deletes an expired one's file on the next list", () => {
    const dir = fresh();
    const a = createNotice(dir, { text: "a", session: "prd-a", topic: "a", minutes: 10, now: NOW });
    const b = createNotice(dir, { text: "b", minutes: 60, now: NOW + MIN });
    expect(listNotices(dir, { now: NOW + 2 * MIN }).map((n) => n.id)).toEqual([a.id, b.id]);
    expect(listNotices(dir, { now: NOW + 11 * MIN }).map((n) => n.id)).toEqual([b.id]);
    expect(existsSync(join(dir, `${a.id}.json`))).toBe(false);
    expect(existsSync(join(dir, `${b.id}.json`))).toBe(true);
  });

  it("lives 60 minutes by default and refuses a life over 24 hours", () => {
    const dir = fresh();
    const n = createNotice(dir, { text: "x", now: NOW });
    expect(Date.parse(n.expiresAt) - NOW).toBe(60 * MIN);
    expect(Date.parse(createNotice(dir, { text: "y", minutes: 1440, now: NOW }).expiresAt) - NOW).toBe(
      1440 * MIN,
    );
    expect(() => createNotice(dir, { text: "z", minutes: 1441, now: NOW })).toThrow(/24 hours/);
    expect(() => createNotice(dir, { text: "z", minutes: 0, now: NOW })).toThrow(NoticeError);
  });

  it("refuses an empty or overlong line, and folds whitespace into one line", () => {
    const dir = fresh();
    expect(() => createNotice(dir, { text: "  \n ", now: NOW })).toThrow(/needs its text/);
    expect(() => createNotice(dir, { text: "x".repeat(MAX_TEXT + 1), now: NOW })).toThrow(
      new RegExp(`at most ${MAX_TEXT} characters \\(this one has ${MAX_TEXT + 1}\\)`),
    );
    expect(() => createNotice(dir, { text: "x".repeat(MAX_TEXT + 1), now: NOW })).toThrow(NoticeError);
    expect(createNotice(dir, { text: "x".repeat(MAX_TEXT), now: NOW }).text).toHaveLength(MAX_TEXT);
    expect(createNotice(dir, { text: "two\n  lines", now: NOW }).text).toBe("two lines");
  });

  it("takes a plan's move notice of 231 characters whole (RISA-1994)", () => {
    const dir = fresh();
    expect(MOVE_NOTICE).toHaveLength(231);
    const n = createNotice(dir, { text: MOVE_NOTICE, now: NOW });
    expect(n.text).toBe(MOVE_NOTICE);
    expect(listNotices(dir, { now: NOW }).map((x) => x.text)).toEqual([MOVE_NOTICE]);
  });

  it("withdraws a live notice, and refuses an unknown or expired id", () => {
    const dir = fresh();
    const n = createNotice(dir, { text: "x", minutes: 5, now: NOW });
    const m = createNotice(dir, { text: "y", minutes: 1, now: NOW });
    expect(() => withdrawNotice(dir, "n99", { now: NOW })).toThrow(/no live notice n99/);
    expect(() => withdrawNotice(dir, "bogus", { now: NOW })).toThrow(NoticeError);
    expect(() => withdrawNotice(dir, m.id, { now: NOW + 2 * MIN })).toThrow(/no live notice/);
    expect(withdrawNotice(dir, n.id, { now: NOW }).id).toBe(n.id);
    expect(listNotices(dir, { now: NOW })).toEqual([]);
    expect(() => withdrawNotice(dir, n.id, { now: NOW })).toThrow(/no live notice/);
  });
});

describe("gateLines and statusPart", () => {
  const notice = (id, session, text = "t") => ({
    id,
    session,
    topic: session?.replace(/^prd-/, "") ?? null,
    text,
    postedAt: new Date(NOW - 3 * MIN).toISOString(),
    expiresAt: new Date(NOW + 57 * MIN).toISOString(),
  });

  it("leaves out the caller's own notices, and prints nothing when only those are live", () => {
    const lines = gateLines([notice("n1", "prd-a", "mine"), notice("n2", "prd-b", "theirs")], "prd-a", {
      now: NOW,
    });
    expect(lines).toEqual(["notice n2 from prd-b (b, 3m ago): theirs"]);
    expect(gateLines([notice("n1", "prd-a")], "prd-a", { now: NOW })).toEqual([]);
  });

  it("prints at most five lines, newest first, the last counting the rest", () => {
    const many = Array.from({ length: 8 }, (_, i) => notice(`n${i + 1}`, `prd-t${i}`));
    const lines = gateLines(many, null, { now: NOW });
    expect(lines).toHaveLength(5);
    expect(lines.slice(0, 4).map((l) => l.split(" ")[1])).toEqual(["n8", "n7", "n6", "n5"]);
    expect(lines[4]).toBe("… and 4 more: pnpm prd notices");
    expect(gateLines(many.slice(0, 5), null, { now: NOW })).toHaveLength(5);
  });

  it("shows a session each notice once, newest first; with no session every call lists them", () => {
    const dir = fresh();
    const post = (text, session, at) => createNotice(dir, { text, session, topic: "t", now: at });
    const a = post("first", "prd-y", NOW - 3 * MIN);
    const b = post("second", "prd-z", NOW - 2 * MIN);
    post("mine", "prd-x", NOW - MIN);
    const ids = (lines) => lines.map((l) => l.split(" ")[1]);
    expect(ids(sessionGateLines(dir, "prd-x", { now: NOW }))).toEqual([b.id, a.id]);
    expect(sessionGateLines(dir, "prd-x", { now: NOW })).toEqual([]);
    const c = post("third", "prd-y", NOW + MIN);
    expect(ids(sessionGateLines(dir, "prd-x", { now: NOW + 2 * MIN }))).toEqual([c.id]);
    expect(sessionGateLines(dir, "prd-x", { now: NOW + 2 * MIN })).toEqual([]);
    // Another session keeps its own record; no session keeps today's output.
    expect(ids(sessionGateLines(dir, "prd-w", { now: NOW + 2 * MIN }))).toHaveLength(4);
    for (let i = 0; i < 2; i++)
      expect(ids(sessionGateLines(dir, null, { now: NOW + 2 * MIN }))).toEqual([c.id, "n3", b.id, a.id]);
    // `notices` still lists every live one.
    expect(listNotices(dir, { now: NOW + 2 * MIN })).toHaveLength(4);
  });

  it("counts only unshown notices in the more line, and shows the rest on the next call", () => {
    const dir = fresh();
    const posted = Array.from({ length: 8 }, (_, i) =>
      createNotice(dir, { text: `o${i}`, session: `prd-o${i}`, now: NOW + i * 1000 }),
    );
    const first = sessionGateLines(dir, "prd-x", { now: NOW + 10_000 });
    expect(first.slice(0, 4).map((l) => l.split(" ")[1])).toEqual(
      posted
        .slice(4)
        .reverse()
        .map((n) => n.id),
    );
    expect(first[4]).toBe("… and 4 more: pnpm prd notices");
    const second = sessionGateLines(dir, "prd-x", { now: NOW + 10_000 });
    expect(second.map((l) => l.split(" ")[1])).toEqual(
      posted
        .slice(0, 4)
        .reverse()
        .map((n) => n.id),
    );
    expect(sessionGateLines(dir, "prd-x", { now: NOW + 10_000 })).toEqual([]);
  });

  it("names the configured command in its messages, not a literal one", () => {
    expect(() => withdrawNotice(testTempDir("notices-cmd-"), "n9")).toThrow(
      `${toolCmd.prd} notices lists them`,
    );
    expect(statusPart([notice("n1", "prd-a")])).toContain(`(${toolCmd.prd} notices)`);
  });

  it("status prints only the count, and nothing when there are none", () => {
    expect(statusPart([])).toBe("");
    expect(statusPart([notice("n1", "prd-a"), notice("n2", null)])).toBe("NOTICES: 2 (pnpm prd notices)\n");
  });
});

describe("pnpm prd notice, notices and the gated commands", () => {
  let main, wt, board;
  const git = (dir, ...a) =>
    execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const prd = (args, { cwd = wt, env = {} } = {}) =>
    spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, RISA_NOTICES_DIR: board, RISA_SESSION: "", RISA_HUB_URL: "", ...env },
    });

  beforeAll(() => {
    main = join(root, "main");
    mkdirSync(join(main, "scripts"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    git(main, "config", "user.email", "t@example.com");
    git(main, "config", "user.name", "T");
    git(main, "config", "core.hooksPath", "/dev/null");
    cpSync(HERE, join(main, "loops"), { recursive: true, filter: (s) => !s.endsWith(".test.mjs") });
    // status-extra.ts, which prints status's notices (RISA-4483), reaches the backlog's and CI's modules.
    for (const dir of ["backlog", "ci"])
      cpSync(join(HERE, "..", dir), join(main, dir), {
        recursive: true,
        filter: (s) => !s.endsWith(".test.mjs"),
      });
    sayModules(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "add", "-A");
    git(main, "commit", "-qm", "base");
    wt = join(main, ".loops", "x");
    git(main, "worktree", "add", "-q", "-b", "prd/x", wt);
  });
  beforeEach(() => {
    board = mkdtempSync(join(root, "cli-"));
  });

  it("notice prints the id, and notices lists it with its session, topic, age and time left", () => {
    const r = prd(["notice", "landing x soon", "--for", "90"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("n1");
    const l = prd(["notices"], { cwd: root });
    expect(l.status, l.stderr).toBe(0);
    expect(l.stdout).toMatch(/^n1 {2}prd-x {2}x {2}\d+s ago, (89m|1h) left: landing x soon$/m);
    const j = JSON.parse(prd(["notices", "--json"], { cwd: root }).stdout);
    expect(j).toMatchObject([{ id: "n1", session: "prd-x", topic: "x", text: "landing x soon" }]);
    expect(prd(["notices", "--done", "n1"], { cwd: root }).stdout).toContain("n1 withdrawn");
    expect(prd(["notices"], { cwd: root }).stdout).toContain("No live notices.");
  });

  it("notice takes a plan's 231-character move notice and prints its id (RISA-1994)", () => {
    const r = prd(["notice", MOVE_NOTICE]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toMatch(/^n\d+$/);
    const j = JSON.parse(prd(["notices", "--json"], { cwd: root }).stdout);
    expect(j.map((n) => n.text)).toContain(MOVE_NOTICE);
  });

  it("refuses a bad --for, an overlong line and an unknown id, exiting non-zero", () => {
    expect(prd(["notice", "x", "--for", "1500"]).stderr).toMatch(/24 hours/);
    expect(prd(["notice", "x", "--for", "soon"]).status).not.toBe(0);
    expect(prd(["notice", "y".repeat(MAX_TEXT + 1)]).status).not.toBe(0);
    expect(prd(["notices", "--json"], { cwd: root }).stdout.trim()).toBe("[]");
    const r = prd(["notices", "--done", "n7"], { cwd: root });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("no live notice n7");
  });

  it("a gated command prints another session's notice on stderr and not its own", () => {
    createNotice(board, { text: "my own", session: "prd-x", topic: "x" });
    createNotice(board, { text: "landed y: sync later", session: "prd-y", topic: "y" });
    const r = prd(["sync"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("up to date");
    expect(r.stdout).not.toContain("notice");
    expect(r.stderr).toMatch(/^notice n2 from prd-y \(y, \d+s ago\): landed y: sync later$/m);
    expect(r.stderr).not.toContain("my own");
  });

  it("prints a notice to the session once: the next gated command leaves it out", () => {
    createNotice(board, { text: "landed y: sync later", session: "prd-y", topic: "y" });
    expect(prd(["sync"]).stderr).toContain("landed y: sync later");
    expect(prd(["sync"]).stderr).not.toContain("landed y");
    createNotice(board, { text: "landed z", session: "prd-z", topic: "z" });
    const r = prd(["sync"]);
    expect(r.stderr).toContain("landed z");
    expect(r.stderr).not.toContain("landed y");
    expect(prd(["notices"], { cwd: root }).stdout).toMatch(/landed y[\s\S]*landed z/);
  });

  it("gate prints nothing on a slice branch and leaves the notice for the PRD's session (RISA-1479)", () => {
    const slice = join(main, ".loops", "x-1");
    if (!existsSync(slice)) git(main, "worktree", "add", "-q", "-b", "slice/x/1", slice, "prd/x");
    createNotice(board, { text: "landed y: sync at your next wave boundary", session: "prd-y", topic: "y" });
    const gate = (cwd) =>
      spawnSync(process.execPath, [join(main, "loops/attention/notice.ts"), "gate", "--self", "prd-x"], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, RISA_NOTICES_DIR: board, RISA_HUB_URL: "" },
      });
    const s = gate(slice);
    expect(s.status, s.stderr).toBe(0);
    expect(s.stdout).toBe("");
    const p = gate(wt);
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(
      /^notice n1 from prd-y \(y, \d+s ago\): landed y: sync at your next wave boundary\n$/,
    );
    expect(gate(wt).stdout).toBe("");
  });

  it("prints at most five lines", () => {
    for (let i = 0; i < 7; i++) createNotice(board, { text: `other ${i}`, session: `prd-o${i}` });
    const r = prd(["sync"]);
    expect(r.stderr.split("\n").filter((l) => l.startsWith("notice ") || l.startsWith("… and"))).toHaveLength(
      5,
    );
  });

  it("keeps the command's own exit code when the board is unreadable", () => {
    createNotice(board, { text: "hidden", session: "prd-y" });
    chmodSync(board, 0o000);
    try {
      const ok = prd(["sync"]);
      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.stderr).not.toContain("hidden");
      const bad = prd(["sync"], { cwd: root });
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("inside a PRD's worktree");
    } finally {
      chmodSync(board, 0o755);
    }
  });

  it("status prints the live notices' count; check --times prints none first", () => {
    createNotice(board, { text: "for status", session: "prd-y", topic: "y" });
    const s = prd(["status"]);
    expect(s.stdout).toMatch(/^NOTICES: 1 \(pnpm prd notices\)$/m);
    expect(s.stdout).not.toContain("for status");
    const t = prd(["check", "--times"], { env: { RISA_CHECK_LOG: join(board, "none.log") } });
    expect(t.stderr).not.toContain("for status");
  });
});
