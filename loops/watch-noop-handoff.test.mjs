// A slice that hands off with no commits of its own (RISA-2532): its hand-off's head is
// the PRD tip it started from, so already in `prd/<topic>`; its first hand-off is still
// raised, and only a re-send (raised already, or its branch merged) is none (RISA-1443).
// On a throwaway .loops and git repo (no real worktree or session).
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { gitInit } from "./test-support/git-init.mjs";
import { handoffPath } from "./sessions/slice-handoff.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** A .loops with slice T-3 on slice/T/3 at prd/T's tip, and its final hand-off of that head. */
function fixture() {
  const root = realpathSync(testTempDir("watch-noop-"));
  const main = join(root, "main");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const tree = join(main, ".loops", "T-3");
  gitInit(["-q", "-b", "prd/T", tree]);
  const git = (/** @type {string[]} */ ...args) => {
    const r = runGroup(
      "git",
      ["-C", tree, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  git("commit", "-q", "--allow-empty", "-m", "chore(T): base");
  git("checkout", "-q", "-b", "slice/T/3");
  const head = git("rev-parse", "HEAD");
  const file = handoffPath(main, "T", 3);
  mkdirSync(dirname(file), { recursive: true });
  const handOff = (/** @type {string} */ at, of = head) =>
    writeFileSync(file, JSON.stringify({ at, head: of, final: true, text: "Hand-off: slice 3\n\nDone." }));
  const env = {
    ...process.env,
    RISA_SESSIONS_DIR: sessions,
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_LEASE_ROOT: join(root, "lease"),
    RISA_BROWSER_LEASES: "",
    RISA_RUN_LOG: join(root, "none.jsonl"),
    RISA_CHECK_LOG: join(root, "none.log"),
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_WATCH_POLL: "1",
    RISA_WATCH_WAKE: "off",
  };
  const watch = (/** @type {string[]} */ ...args) => {
    const r = runGroup("node", [join(HERE, "sessions", "watch.ts"), "T", "--json", ...args], {
      encoding: "utf8",
      env,
    });
    return { status: r.status, out: r.status === 0 ? JSON.parse(String(r.stdout)).workers : [] };
  };
  return { git, head, handOff, watch };
}

describe("a no-op slice's hand-off (RISA-2532)", () => {
  it("is raised once though its head is in the PRD branch; a re-send is none", () => {
    const { handOff, head, watch } = fixture();
    handOff("2026-12-07T10:00:00.000Z");
    const woke = watch("--wait", "--timeout", "30");
    expect(woke.status).toBe(0);
    expect(woke.out).toEqual([expect.objectContaining({ name: "T-3", action: "handoff" })]);
    // Raised by --wait: the same hand-off again is a re-send.
    const again = watch();
    expect(again.out).toEqual([expect.objectContaining({ name: "T-3", action: "none" })]);
    expect(again.out[0].reason).toContain(`hand-off of ${head.slice(0, 7)} already merged`);
    // A newer one (a fix request's answer with nothing to change) is raised again.
    handOff("2026-12-07T11:00:00.000Z");
    expect(watch().out[0].action).toBe("handoff");
  });

  it("a hand-off of a branch already merged into the PRD branch stays none", () => {
    const { git, handOff, watch } = fixture();
    // The slice commits, and prd/T merges it (a merge commit whose second parent is its head).
    git("commit", "-q", "--allow-empty", "-m", "feat(T): the slice's change");
    const head = git("rev-parse", "HEAD");
    git("checkout", "-q", "prd/T");
    git("commit", "-q", "--allow-empty", "-m", "chore(T): another slice");
    git("merge", "-q", "--no-ff", "-m", "chore(T): merge slice 3", "slice/T/3");
    git("checkout", "-q", "slice/T/3");
    handOff("2026-12-07T10:00:00.000Z", head);
    const r = watch();
    expect(r.out).toEqual([expect.objectContaining({ name: "T-3", action: "none" })]);
    expect(r.out[0].reason).toContain(`hand-off of ${head.slice(0, 7)} already merged`);
  });
});
