// with_backlog_lock (lib.sh): a stale lock is taken over under its guard, so of
// two waiters on one stale lock exactly one takes it and the other waits for it
// (RISA-367). A throwaway repo with the scripts copied in; nothing here reaches
// the real repository. The two-waiter test starts both waiters on a fresh lock
// and ages it only once both are waiting, and its seams put both waiters at the
// replace step at once unless the guard keeps one out, so a takeover without the
// guard fails it every run (RISA-1173). With `date` 15 s ahead of the file
// clock, a live guard looked a crashed taker's and both took it (RISA-1210). Of
// two waiters on a crashed guard, the slower one's removal removed the fresh
// guard the faster had made since, and both took the lock (RISA-1211). A guard judged
// crashed by age alone let a waiter replace a live lock under a taker that had
// merely stalled past 10 s; a guard whose taker still runs stands (RISA-1286).
// On CI's ubuntu-26.04 the mkdir command (Rust coreutils) isn't exclusive, and two
// callers at once both took a free lock; it is made with _mkdir_excl (RISA-1593).
// Tests ./shared/lib.sh
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./test-support/config-fixture.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
let root, repo, lock;

beforeEach(() => {
  root = realpathSync(tempDir("backlog-lock-"));
  repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", repo]);
  cpSync(HERE, join(repo, "loops"), { recursive: true, filter: (src) => !src.endsWith(".test.mjs") });
  const name = execFileSync("bash", ["-c", "source loops/shared/lib.sh && echo $project_name"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();
  lock = join(repo, ".git", `${name}-backlog.lock`);
  mkdirSync(lock);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The lock becomes a crashed writer's: a minute old. */
const stale = () => {
  const old = Date.now() / 1000 - 60;
  utimesSync(lock, old, old);
};

/** Resolves once every one of `files` (in root) exists; throws after `ms`. */
async function until(files, ms) {
  const end = Date.now() + ms;
  while (!files.every((f) => existsSync(join(root, f)))) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${files.join(", ")}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

// A waiter: it marks itself waiting before it asks for the lock. Once it judges
// the lock stale it waits until every waiter in `all` has too, so their takeovers
// race. About to replace the lock, it waits (up to `meet` seconds) for every
// waiter to get there too, which only a takeover without the guard lets happen;
// there "b" goes second, so it replaces the lock "a" has just made. Under the
// lock it logs its stay.
// With `skew`, its `date +%s` runs that many seconds ahead of the file clock.
// With `race`, the two waiters meet at a crashed guard instead: both judge it
// stale, "a" removes it first and takes a fresh guard, and only then "b" goes on
// to remove the stale one, while "a" waits under its guard and logs whether its
// guard still stands.
// With `live`, it only counts its tries on the stale lock (one per pass past the
// guard) and logs a guard it judges a crashed taker's.
// With `shim`, a mkdir command that "makes" a folder already there is first on its
// PATH (nonExclusiveMkdir), and it asks for the lock only once every waiter in `all`
// is waiting, so all ask at once.
const waiter = (
  id,
  all,
  { meet = scaledWait(1000) / 1000, skew = 0, race = false, live = false, shim = false } = {},
) =>
  new Promise((resolve) => {
    const every = (kind) => all.map((w) => `[[ -e $B/${kind}-${w} ]]`).join(" && ");
    const script = `source loops/shared/lib.sh
_backlog_lock_seen_stale() {
  touch "$B/seen-$ID"
  until ${every("seen")}; do sleep 0.05; done
}
_backlog_lock_taking() {
  touch "$B/taking-$ID"
  local tries=$(( ${Math.ceil(meet * 20)} ))
  until ${every("taking")}; do ((tries-- > 0)) || return 0; sleep 0.05; done
  if [[ $ID == b ]]; then sleep 0.2; fi
}
${
  race
    ? `_backlog_lock_guard_stale() {
  touch "$B/guard-stale-$ID"
  until ${every("guard-stale")}; do sleep 0.05; done
  if [[ $ID == b ]]; then until [[ -e $B/taking-a ]]; do sleep 0.05; done; fi
}
_backlog_lock_taking() {
  touch "$B/taking-$ID"
  [[ $ID == a ]] || return 0
  sleep 0.6
  if [[ -d $guard ]]; then echo "guard stands" >> "$B/log"; else echo "guard gone" >> "$B/log"; fi
}`
    : ""
}
${
  live
    ? `_backlog_lock_seen_stale() { echo >> "$B/tries-$ID"; }
_backlog_lock_guard_stale() { echo "guard judged crashed" >> "$B/log"; }`
    : ""
}
hold() { echo "in $ID" >> "$B/log"; sleep 0.5; echo "out $ID" >> "$B/log"; }
touch "$B/waiting-$ID"
${shim ? `until ${every("waiting")}; do sleep 0.01; done` : ""}
with_backlog_lock hold`;
    const env = { ...process.env, B: root, ID: id };
    if (skew) {
      const dateShim = join(root, "shim");
      mkdirSync(dateShim, { recursive: true });
      const real = execFileSync("bash", ["-c", "command -v date"], { encoding: "utf8" }).trim();
      const date = `#!/bin/bash\nif [[ $1 == +%s ]]; then echo $(( $(${real} +%s) + ${skew} )); else exec ${real} "$@"; fi\n`;
      writeFileSync(join(dateShim, "date"), date, { mode: 0o755 });
      env.PATH = `${dateShim}:${env.PATH}`;
    }
    if (shim) env.PATH = `${nonExclusiveMkdir()}:${env.PATH}`;
    const child = spawn("bash", ["-c", script], { cwd: repo, env });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => resolve({ status, err }));
  });
/** The mkdir command's own path, for the shim to call. */
const MKDIR = execFileSync("bash", ["-c", "command -v mkdir"], { encoding: "utf8" }).trim();

/** A mkdir like ubuntu-26.04's when two run at once: one that "makes" a folder already
 * there (the create fails, the folder is there, it calls that made), in root/mkdir-shim;
 * that folder, for PATH. */
function nonExclusiveMkdir() {
  const bin = join(root, "mkdir-shim");
  if (!existsSync(bin)) {
    mkdirSync(bin);
    writeFileSync(
      join(bin, "mkdir"),
      `#!/bin/sh\nfor a; do last=$a; done\n"${MKDIR}" "$@" 2>/dev/null || [ -d "$last" ]\n`,
      { mode: 0o755 },
    );
  }
  return bin;
}
const log = () => readFileSync(join(root, "log"), "utf8").trim().split("\n");

describe("with_backlog_lock over a stale lock", () => {
  it("takes it over alone and drops it after", async () => {
    stale();
    expect(await waiter("a", ["a"])).toEqual({ status: 0, err: "" });
    expect(log()).toEqual(["in a", "out a"]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("two waiters on it: exactly one takes it, the other waits its turn", async () => {
    // Both wait on a live lock first; it goes stale only once both are waiting.
    const both = Promise.all([waiter("a", ["a", "b"]), waiter("b", ["a", "b"])]);
    await until(["waiting-a", "waiting-b"], scaledWait(5000));
    stale();
    const results = await both;
    expect(results).toEqual([
      { status: 0, err: "" },
      { status: 0, err: "" },
    ]);
    const [first, ...rest] = log();
    const id = first.slice(3);
    const other = id === "a" ? "b" : "a";
    // Never two holders at once: one stay ends before the other starts.
    expect([first, ...rest]).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("two waiters on a crashed guard: the slower one's removal leaves the fresh guard, one at a time (RISA-1211)", async () => {
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    const owner = join(guard, "owner.crashed");
    writeFileSync(owner, "");
    const old = Date.now() / 1000 - 60;
    utimesSync(owner, old, old);
    utimesSync(guard, old, old);
    stale();
    expect(
      await Promise.all([waiter("a", ["a", "b"], { race: true }), waiter("b", ["a", "b"], { race: true })]),
    ).toEqual([
      { status: 0, err: "" },
      { status: 0, err: "" },
    ]);
    // "a"'s guard stood, and one held the lock at a time. Not always "a" first:
    // "b"'s own mkdir can land between "a"'s removal of the stale lock and its
    // mkdir, and then "a" waits its turn (RISA-1286).
    const [guardLine, first, ...rest] = log();
    expect(guardLine).toBe("guard stands");
    const id = first.slice(3);
    const other = id === "a" ? "b" : "a";
    expect([first, ...rest]).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(guard)).toBe(false);
    expect(readdirSync(join(repo, ".git")).filter((n) => n.includes(".takeover"))).toEqual([]);
  });

  it("a live taker's guard, however old, is never judged a crashed one's (RISA-1286)", async () => {
    // A taker stalled past the guard's 10 s while it runs (a loaded machine): its
    // guard looks crashed by age alone, and a waiter that removed it would replace
    // the lock under the taker. This process stands in for the live taker.
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    const owner = join(guard, `owner.${process.pid}.live`);
    writeFileSync(owner, "");
    const old = Date.now() / 1000 - 60;
    utimesSync(owner, old, old);
    utimesSync(guard, old, old);
    stale();
    const done = waiter("a", ["a"], { live: true });
    // Its second try means its first went past the guard and left it standing.
    const tries = () =>
      existsSync(join(root, "tries-a")) ? readFileSync(join(root, "tries-a"), "utf8").length : 0;
    const end = Date.now() + scaledWait(10_000);
    while (tries() < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    expect(tries()).toBeGreaterThanOrEqual(2);
    expect(existsSync(owner)).toBe(true);
    // The taker lets go the way _drop_guard does: its owner file, then the folder,
    // tolerating a waiter's guard renamed in between (RISA-1804).
    rmSync(owner);
    try {
      rmdirSync(guard);
    } catch (e) {
      if (e.code !== "ENOTEMPTY" && e.code !== "ENOENT" && e.code !== "EEXIST") throw e;
    }
    expect(await done).toEqual({ status: 0, err: "" });
    expect(log()).toEqual(["in a", "out a"]);
    expect(existsSync(lock)).toBe(false);
  });

  it("two waiters whose date runs 15 s ahead of the file clock: still one at a time (RISA-1210)", async () => {
    const both = Promise.all([waiter("a", ["a", "b"], { skew: 15 }), waiter("b", ["a", "b"], { skew: 15 })]);
    await until(["waiting-a", "waiting-b"], scaledWait(5000));
    stale();
    expect(await both).toEqual([
      { status: 0, err: "" },
      { status: 0, err: "" },
    ]);
    const [first] = log();
    const id = first.slice(3);
    const other = id === "a" ? "b" : "a";
    expect(log()).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });
});

describe("with_backlog_lock on a free lock", () => {
  it("two callers at once where the mkdir command isn't exclusive: one at a time (RISA-1593)", async () => {
    rmSync(lock, { recursive: true });
    const results = await Promise.all([
      waiter("a", ["a", "b"], { shim: true }),
      waiter("b", ["a", "b"], { shim: true }),
    ]);
    expect(results).toEqual([
      { status: 0, err: "" },
      { status: 0, err: "" },
    ]);
    const [first] = log();
    const id = first.slice(3);
    const other = id === "a" ? "b" : "a";
    expect(log()).toEqual([`in ${id}`, `out ${id}`, `in ${other}`, `out ${other}`]);
    expect(existsSync(lock)).toBe(false);
  });
});
