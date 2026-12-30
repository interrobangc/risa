// with_backlog_lock (lib.sh): a shell command under the backlog's lock, one that stands taken by
// shared/lock.ts's command, so a shell holder and a backlog write in Node shut each other out, and
// of two waiters on a stale lock exactly one takes it at a time, whichever each is (RISA-367,
// RISA-989). The rules themselves, their races lined up, are in shared/lock.test.mjs. A throwaway
// repo with the scripts copied in; nothing here reaches the real repository.
// Tests ./shared/lib.sh
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import "./test-support/config-fixture.mjs";
import { sayModules } from "./test-support/test-backlog-files.mjs";
import { withLock } from "./shared/lock.ts";
import { scaledWait } from "./test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const LOCK_TS = new URL("./shared/lock.ts", import.meta.url).href;
let root, repo, lock, path;

// The repo, its copy of the scripts the slow part, is the file's own; each case has a folder of its own.
beforeAll(() => {
  repo = join(realpathSync(tempDir("backlog-lock-repo-")), "repo");
  runGroup("git", ["init", "-q", "-b", "dev", repo]);
  cpSync(HERE, join(repo, "loops"), { recursive: true, filter: (src) => !src.endsWith(".test.mjs") });
  sayModules(repo);
  const name = runGroup("bash", ["-c", "source loops/shared/lib.sh && echo $project_name"], {
    cwd: repo,
    encoding: "utf8",
  }).stdout.trim();
  lock = join(repo, ".git", `${name}-backlog.lock`);
});
afterAll(() => removeTemp(join(repo, "..")));
beforeEach(() => {
  path = process.env.PATH;
  root = realpathSync(tempDir("backlog-lock-"));
});
afterEach(() => {
  removeTemp(root);
  // What a failed case left, so that the next one starts on a free lock.
  for (const n of readdirSync(join(repo, ".git")))
    if (n.includes("backlog.lock")) rmSync(join(repo, ".git", n), { recursive: true, force: true });
});

/** A crashed writer's lock: a minute old. */
const stale = () => {
  mkdirSync(lock);
  const old = Date.now() / 1000 - 60;
  utimesSync(lock, old, old);
};
const log = () => readFileSync(join(root, "log"), "utf8").trim().split("\n");

/** Resolves once root's FILE exists. */
async function until(file) {
  const end = Date.now() + scaledWait(20_000);
  while (!existsSync(join(root, file))) {
    if (Date.now() > end) throw new Error(`no ${file}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A child's exit and stderr. */
const ended = (child) =>
  new Promise((resolve) => {
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => resolve({ status, err }));
  });
const envOf = (id) => ({ ...process.env, B: root, ID: id, LOCK: lock, PATH: path });

/** A mkdir command like ubuntu-26.04's when two run at once, first on the children's PATH: it
 * "makes" a folder already there (RISA-1430). */
function nonExclusiveMkdir() {
  const real = runGroup("bash", ["-c", "command -v mkdir"], { encoding: "utf8" }).stdout.trim();
  const bin = join(root, "bin");
  mkdirSync(bin);
  const text = `#!/bin/sh\nfor a; do last=$a; done\n"${real}" "$@" 2>/dev/null || [ -d "$last" ]\n`;
  writeFileSync(join(bin, "mkdir"), text, { mode: 0o755 });
  path = `${bin}:${path}`;
}

/** A shell that runs SCRIPT, lib.sh sourced, as ID; `hold` logs its stay under the lock. */
const shell = (id, script = "with_backlog_lock hold") =>
  ended(
    spawnGroup(
      "bash",
      [
        "-c",
        `source loops/shared/lib.sh
hold() { echo "in $ID" >> "$B/log"; sleep 0.5; echo "out $ID" >> "$B/log"; }
${script}`,
      ],
      { cwd: repo, env: envOf(id) },
    ),
  );
/** A Node writer that holds the lock as a backlog write does, as ID. */
const writer = (id) =>
  ended(
    spawnGroup(
      "node",
      [
        "--input-type=module",
        "-e",
        `import { appendFileSync } from "node:fs";
import { withLock } from ${JSON.stringify(LOCK_TS)};
const { B, ID, LOCK } = process.env;
withLock(LOCK, () => {
  appendFileSync(B + "/log", "in " + ID + "\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  appendFileSync(B + "/log", "out " + ID + "\\n");
});`,
      ],
      { cwd: repo, env: envOf(id) },
    ),
  );

/** One stay after the other in the log, never two holders at once, and nothing left behind. */
function oneAtATime() {
  const id = log()[0].slice(3);
  const other = id === "a" ? "b" : "a";
  expect(log()).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
  expect(readdirSync(join(repo, ".git")).filter((n) => n.includes("backlog.lock"))).toEqual([]);
}
const fine = { status: 0, err: "" };

describe("with_backlog_lock", () => {
  it("of two waiters on a stale lock, two shells or a shell and a backlog write, one holds it at a time", async () => {
    stale();
    expect(await Promise.all([shell("a"), shell("b")])).toEqual([fine, fine]);
    oneAtATime();
    writeFileSync(join(root, "log"), "");
    stale();
    expect(await Promise.all([shell("a"), writer("b")])).toEqual([fine, fine]);
    oneAtATime();
  });

  it("two shells at once on a free lock, where the mkdir command isn't exclusive: one at a time (RISA-1593)", async () => {
    nonExclusiveMkdir();
    const meet = 'touch "$B/at-$ID"; until [[ -e $B/at-a && -e $B/at-b ]]; do sleep 0.01; done; ';
    const ask = `${meet}with_backlog_lock hold`;
    expect(await Promise.all([shell("a", ask), shell("b", ask)])).toEqual([fine, fine]);
    oneAtATime();
  });

  it("a shell holder shuts a backlog write out, and a backlog write a shell", async () => {
    const held = shell(
      "a",
      `with_backlog_lock eval 'touch "$B/held"; until [[ -e $B/go ]]; do sleep 0.02; done'`,
    );
    await until("held");
    expect(() => withLock(lock, () => {}, { waitMs: 200, what: "backlog" })).toThrow(/^backlog is locked/);
    writeFileSync(join(root, "go"), "");
    expect(await held).toEqual(fine);

    let waiting;
    withLock(lock, () => {
      waiting = shell("b", 'touch "$B/asks"; with_backlog_lock eval \'echo "in $ID" >> "$B/log"\'');
      const end = Date.now() + scaledWait(20_000);
      const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      while (!existsSync(join(root, "asks")) && Date.now() < end) nap(20);
      nap(600);
      expect(existsSync(join(root, "log"))).toBe(false);
    });
    expect(await waiting).toEqual(fine);
    expect(log()).toEqual(["in b"]);
  });

  it("gives the command's own status with the lock dropped, and runs no command without the lock", async () => {
    expect(await shell("a", "with_backlog_lock eval 'die stopped'")).toMatchObject({
      status: 1,
      err: expect.stringContaining("stopped"),
    });
    expect(existsSync(lock)).toBe(false);
    const r = await shell("b", 'project_name=no/such; with_backlog_lock hold; echo went on >> "$B/log"');
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/ENOENT/);
    expect(existsSync(join(root, "log"))).toBe(false);
  });
});
