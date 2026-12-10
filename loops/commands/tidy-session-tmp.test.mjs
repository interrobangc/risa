// tidy's sessions' temp folders (RISA-2538): collectSessionTmp (tidy-cli.mjs) on a temp
// root, sessions folder and machine config, sorted by tidy() (tidy.mjs). The live
// sessions are records naming this test's own process.
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectSessionTmp } from "./tidy-cli.mjs";
import { tidy } from "./tidy.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const HOUR = 3600_000;
const ago = (/** @type {string} */ p, /** @type {number} */ ms) =>
  utimesSync(p, new Date(Date.now() - ms), new Date(Date.now() - ms));
const liveRecord = () =>
  JSON.stringify({ pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000).toISOString() });

/** A temp machine: this repo (main), another repo, the tmp root and the env pointing at them. */
function machine() {
  const root = testTempDir("tidy-tmp-");
  const main = join(root, "main");
  const other = join(root, "other");
  const sessions = join(root, "sessions");
  const tmp = join(root, "tmp");
  for (const d of [main, join(other, ".loops", ".sessions"), sessions, tmp])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: main }, { path: other }] }));
  writeFileSync(join(sessions, "backlog.json"), liveRecord());
  writeFileSync(join(other, ".loops", ".sessions", "prd-shared.json"), liveRecord());
  // An ended record holds no name.
  writeFileSync(
    join(sessions, "prd-gone.json"),
    JSON.stringify({ pid: process.pid, ended: "2026-01-01T00:00:00Z" }),
  );
  const env = {
    HOME: root,
    RISA_TMP_ROOT: tmp,
    RISA_SESSIONS_DIR: sessions,
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
  };
  const outside = join(root, "outside");
  mkdirSync(outside);
  for (const name of ["prd-gone", "backlog", "prd-shared", "prd-fresh"]) {
    mkdirSync(join(tmp, name, "sub"), { recursive: true });
    writeFileSync(join(tmp, name, "sub", "f.txt"), "x");
    for (const p of [join(tmp, name, "sub", "f.txt"), join(tmp, name, "sub"), join(tmp, name)])
      ago(p, 48 * HOUR);
  }
  // Old folder mtime, but a file deep inside written an hour ago.
  ago(join(tmp, "prd-fresh", "sub", "f.txt"), HOUR);
  // A loose file and a symlink to a folder outside the root: neither is a session's folder.
  writeFileSync(join(tmp, "loose.txt"), "x");
  ago(join(tmp, "loose.txt"), 48 * HOUR);
  symlinkSync(outside, join(tmp, "linked"));
  return { root, main, tmp, env, outside };
}

describe("tidy's sessions' temp folders", () => {
  it("lists only an old folder no live session on the machine holds", () => {
    const { main, tmp, env } = machine();
    const facts = collectSessionTmp({ main, env });
    const { safe, kept } = tidy({ sessionTmp: facts });
    expect(safe.map((f) => [f.kind, f.target, f.path])).toEqual([
      ["session-tmp", "prd-gone", join(tmp, "prd-gone")],
    ]);
    expect(kept).toEqual([]);
  });

  it("removes nothing, and says why, when the machine's repos can't be read", () => {
    const { main, root, env } = machine();
    writeFileSync(join(root, "machine.json"), "not json");
    const { safe, kept } = tidy({ sessionTmp: collectSessionTmp({ main, env }) });
    expect(safe).toEqual([]);
    expect(kept.map((f) => f.kind)).toEqual(["session-tmp"]);
    expect(kept[0].why).toBeTruthy();
  });
});
