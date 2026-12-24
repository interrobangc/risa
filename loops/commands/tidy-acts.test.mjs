// What `tidy --yes` does about each finding (./tidy-acts.ts), on temp folders: each kind that is a path's goes,
// the rest go through whoever owns them (tidy-cli.test.mjs, tidy.test.mjs, tidy-releases.test.mjs).
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { act } from "./tidy-acts.ts";

const OLD = new Date(Date.now() - 30 * 86400_000);
/** @typedef {import("../build/door.ts").Finding} Finding */

/** What ACT said, a line each, and how many it says failed. */
const acting = (/** @type {Finding[]} */ safe, /** @type {string} */ main, env = {}) => {
  /** @type {string[]} */ const said = [];
  const log = (/** @type {unknown} */ line) => void said.push(String(line));
  const spies = [vi.spyOn(console, "log").mockImplementation(log), vi.spyOn(console, "error").mockImplementation(log)]; // prettier-ignore
  try {
    return { failed: act(safe, main, [], env), said };
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
};

describe("act", () => {
  /** A file or folder NAME in a temp folder, a month old. */
  const laid = (/** @type {string} */ name, dir = false) => {
    const path = join(testTempDir("tidy-acts-"), name);
    if (dir) mkdirSync(path);
    else writeFileSync(path, "x");
    utimesSync(path, OLD, OLD);
    return path;
  };

  it.each(["slot", "hang-log", "loose", "job"])("removes a %s and says so", (kind) => {
    const path = laid("a", kind === "slot");
    const f =
      kind === "job" ? { kind, target: "j-1", why: "", paths: [path] } : { kind, target: path, why: "" };
    expect(acting([f], "/nowhere")).toEqual({ failed: 0, said: [`removed ${kind} ${f.target}`] });
    expect(existsSync(path)).toBe(false);
  });

  it("keeps a loose file written to since it was read, and is done with one already gone", () => {
    const path = laid("a");
    utimesSync(path, new Date(), new Date());
    const kept = acting([{ kind: "loose", target: path, why: "" }], "/nowhere");
    expect(kept).toEqual({ failed: 0, said: [`kept loose ${path}: written to since it was read`] });
    expect(existsSync(path)).toBe(true);
    const gone = acting([{ kind: "loose", target: `${path}-gone`, why: "" }], "/nowhere");
    expect(gone).toEqual({ failed: 0, said: [`removed loose ${path}-gone (already gone)`] });
  });

  it("keeps a session's temp folder whose name it can't clear, after all the rest", () => {
    const [tmp, slot] = [laid("prd-shelf", true), laid("3", true)];
    const { failed, said } = acting(
      [
        { kind: "session-tmp", target: "prd-shelf", path: tmp, why: "" },
        { kind: "slot", target: slot, why: "" },
      ],
      "/nowhere",
      { RISA_MACHINE_CONFIG: "", HOME: testTempDir("tidy-home-") },
    );
    expect(failed).toBe(0);
    expect(said).toEqual([
      `removed slot ${slot}`,
      "kept session-tmp prd-shelf: a session holds the name again",
    ]);
    expect(existsSync(tmp)).toBe(true);
  });

  it("counts what fails, goes on, and removes nothing of a kind it doesn't know", () => {
    const slot = laid("3", true);
    const { failed, said } = acting(
      [
        { kind: "archive", target: "0 items", why: "", ids: [] },
        { kind: "constructor", target: "x", why: "" },
        { kind: "slot", target: slot, why: "" },
      ],
      "/nowhere",
    );
    expect(failed).toBe(2);
    expect(said).toEqual([
      "couldn't remove 0 items (see above)",
      "tidy: no way to remove constructor x",
      `removed slot ${slot}`,
    ]);
  });

  // Every kind, in a copy whose rm.sh and backlog tool only say what they were asked: the acts' order is the
  // findings' own, a kind that acts once for all of its findings acting at its first, a session's folder last.
  it("acts on each kind in the findings' order, a once-only kind at its first and a session's folder last", () => {
    const repo = testTempDir("tidy-acts-order-");
    copyLoops(repo, { roots: ["loops/commands/tidy-acts.ts"] });
    const at = (/** @type {string} */ f) => join(repo, "loops/commands", f);
    writeFileSync(at("rm.sh"), 'echo "acted worktree ${1%-*}"\n');
    writeFileSync(at("backlog-front.ts"), 'console.log("acted rows", ...process.argv.slice(2));\n');
    const kinds = ["session-tmp", "worktree", "record", "ended", "branch", "remote", "remote", "ci-ref", "quarantine", "quarantine", "slot", "lease", "test-db", "volume", "hang-log", "loose", "job", "archive", "registry-archive", "asks", "release"]; // prettier-ignore
    writeFileSync(
      at("every-act.ts"),
      `import { act } from "./tidy-acts.ts";
const of = (kind, i) => ({ kind, target: kind + "-" + i, why: "", ids: ["I-1"], paths: [], pid: 5, sha: "abc" });
act(${JSON.stringify(kinds)}.map(of), process.cwd(), []);\n`,
    );
    const env = childEnv({ PATH: process.env.PATH, HOME: join(repo, "home"), RISA_MACHINE_CONFIG: "" });
    // One stream, so what each act says keeps its place.
    const r = runGroup("bash", ["-c", 'exec "$0" "$1" 2>&1', process.execPath, at("every-act.ts")], { cwd: repo, env, encoding: "utf8" }); // prettier-ignore
    expect(r.status, r.stdout).toBe(0);
    const ends = r.stdout.split("\n").filter((l) => /^(?:removed|marked ended|archived|kept|couldn't remove) /.test(l)); // prettier-ignore
    const longest = [...new Set(kinds)].sort((x, y) => y.length - x.length);
    const acted = ends.map((l) => longest.find((k) => l.includes(` ${k}`)) ?? l);
    expect(acted).toEqual([...new Set(kinds.filter((k) => k !== "session-tmp")), "session-tmp"]);
    expect(r.stdout).toContain("acted worktree worktree\n");
    expect(r.stdout).toContain("acted rows archive I-1\n");
  });
});
