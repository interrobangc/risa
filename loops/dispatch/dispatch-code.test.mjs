// The dispatcher's code check between ticks and its re-exec on new code
// (B-809): the loop's pure parts, and dispatch.mjs on dispatch-fixture.mjs's
// throwaway repo.
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { codeHash, mainCheckout, lockHolder, runLoop, staleCode } from "../dispatch.mjs";
import {
  HERE,
  main,
  loops,
  env,
  scripts,
  ok,
  dstate,
  logText,
  setRows,
  until,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { createHash } from "node:crypto";
import { copyLoopsFolders } from "../test-support/test-loops-files.mjs";

useDispatchRepo();

/** The log for a wait: empty until the dispatcher has written it (its state file can come first: RISA-1105). */
const logSoFar = () => (existsSync(join(loops, ".dispatch.log")) ? logText() : "");
/** What READ gives for a failure's message, or why it can't: a read that fails there would hide the failure itself. */
const orWhy = (/** @type {() => string} */ read) => {
  try {
    return read();
  } catch (e) {
    return `(unread: ${e})`;
  }
};

describe("the code check between ticks (B-809)", () => {
  const STOP = new Error("stop");
  /** Runs the loop with a fake sleep that ends it after TICKS ticks; CODES are the main checkout's hashes. */
  const drive = async (/** @type {(string | null)[]} */ codes, ticks = 3) => {
    let steps = 0;
    let checks = 0;
    const end = runLoop({
      every: 60,
      started: "aaa",
      current: () => codes[Math.min(checks++, codes.length - 1)],
      step: () => void steps++,
      sleep: async () => {
        if (steps >= ticks) throw STOP;
      },
    }).catch((e) => (e === STOP ? "ran on" : Promise.reject(e)));
    return { end: await end, steps, checks };
  };

  it("a changed hash ends the loop between ticks, before the next tick", async () => {
    expect(await drive(["aaa", "bbb"])).toEqual({
      end: { stale: true, from: "aaa", to: "bbb" },
      steps: 2,
      checks: 2,
    });
  });

  it("an unchanged or unreadable hash keeps ticking", async () => {
    expect(await drive(["aaa"])).toEqual({ end: "ran on", steps: 3, checks: 2 });
    expect(await drive([null])).toEqual({ end: "ran on", steps: 3, checks: 2 });
    expect(staleCode(null, "bbb")).toBe(false);
    expect(staleCode("aaa", "aaa")).toBe(false);
    expect(staleCode("aaa", "bbb")).toBe(true);
  });

  it("--once ticks once and never checks", async () => {
    let checks = 0;
    let steps = 0;
    const end = await runLoop({
      every: 60,
      once: true,
      started: "aaa",
      current: () => (checks++, "bbb"),
      step: () => void steps++,
    });
    expect({ end, steps, checks }).toEqual({ end: { stale: false }, steps: 1, checks: 0 });
  });

  // The tool lives outside the project: the repo is the one lib.sh found (RISA_MAIN).
  it("takes the main checkout from RISA_MAIN, else the checkout this file is in", () => {
    const was = process.env.RISA_MAIN;
    try {
      process.env.RISA_MAIN = "/fictional/project";
      expect(mainCheckout()).toBe("/fictional/project");
      delete process.env.RISA_MAIN;
      // The main checkout, even from a linked worktree (a slice's): its common git dir's folder.
      const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        cwd: HERE,
        encoding: "utf8",
      }).trim();
      expect(mainCheckout()).toBe(dirname(common));
    } finally {
      if (was === undefined) delete process.env.RISA_MAIN;
      else process.env.RISA_MAIN = was;
    }
  });

  it("hashes the non-test .mjs files of loops and backlog", () => {
    const r = realpathSync(tempDir("dispatch-code-"));
    try {
      expect(codeHash(r)).toBeNull();
      for (const d of ["loops", "backlog"]) mkdirSync(join(r, d), { recursive: true });
      writeFileSync(join(r, "loops/a.mjs"), "1");
      writeFileSync(join(r, "backlog/b.mjs"), "2");
      const h = codeHash(r);
      expect(h).toMatch(/^[0-9a-f]{12}$/);
      for (const f of ["a.test.mjs", "land-fixture.mjs", "notes.md", "x.sh"])
        writeFileSync(join(r, "loops", f), "3");
      expect(codeHash(r)).toBe(h);
      writeFileSync(join(r, "backlog/b.mjs"), "22");
      expect(codeHash(r)).not.toBe(h);
      // An agent program's adapter, in a folder inside a code folder (RISA-4804).
      mkdirSync(join(r, "loops/providers/adapters"), { recursive: true });
      writeFileSync(join(r, "loops/providers/door.ts"), "4");
      writeFileSync(join(r, "loops/providers/adapters/parrot.ts"), "5");
      const nested = codeHash(r);
      writeFileSync(join(r, "loops/providers/adapters/parrot.ts"), "55");
      expect(codeHash(r)).not.toBe(nested);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });
});

describe("re-exec on new code (B-809)", () => {
  it(
    "a landing on the main checkout re-execs the running dispatcher between ticks: same pid and lock, new code",
    async () => {
      setRows([]);
      const file = scripts("scheduling/drain-rules.ts");
      const before = readFileSync(file, "utf8");
      // Swapped in whole: a dispatcher that hashed a file written in place, emptied first, would start on half of it.
      const put = (/** @type {string} */ text) => {
        writeFileSync(`${file}.next`, text);
        renameSync(`${file}.next`, file);
      };
      const said = join(testTempDir("dispatch-code-"), "said");
      const fd = openSync(said, "a");
      const child = spawn("node", [scripts("dispatch.mjs"), "--every", "1"], {
        cwd: main,
        env,
        stdio: ["ignore", fd, fd],
      });
      closeSync(fd);
      /** @type {string | null} */
      let ended = null;
      const exited = new Promise((r) =>
        child.on("exit", (code, signal) => {
          ended = `${signal ?? code}`;
          r(code);
        }),
      );
      // A dispatcher's start takes seconds on a busy runner; one that ended never gets there (RISA-5775).
      const reached = async (/** @type {string} */ what, /** @type {() => boolean} */ there) => {
        let ok = false;
        /** @type {unknown} */
        let cause;
        try {
          await until(() => (ok = there()) || ended !== null, 60_000);
        } catch (e) {
          cause = e;
        }
        if (!ok)
          throw new Error(
            `the dispatcher ${ended === null ? "runs" : `ended (${ended})`} but never ${what}${cause ? ` (${cause})` : ""}:\n${orWhy(() => readFileSync(said, "utf8"))}\n${orWhy(logSoFar)}`,
            { cause },
          );
      };
      try {
        await reached(
          "started",
          () => existsSync(join(loops, ".dispatch.json")) && /started \(pid/.test(logSoFar()),
        );
        const old = dstate().code;
        expect(old).toMatchObject({ hash: codeHash(main), pid: child.pid });
        expect(logText()).not.toContain("re-exec");
        put(`${before}\n// a landing\n`);
        await reached("re-exec'd", () => logSoFar().includes("re-exec'd on new code"));
        const now = dstate().code;
        expect(now).toMatchObject({ hash: codeHash(main), pid: child.pid });
        expect(now.hash).not.toBe(old.hash);
        expect(logText()).toContain(`re-exec: the tool's code changed (${old.hash} -> ${now.hash})`);
        expect(logText()).toContain(`re-exec'd on new code ${now.hash} (was ${old.hash}; pid ${child.pid}`);
        expect(lockHolder(join(loops, ".dispatch.lock"))).toBe(child.pid);
        expect(ok(["--stop"])).toContain(`Stopped the dispatcher (pid ${child.pid})`);
        expect(await exited).toBe(0);
      } finally {
        put(before);
        child.kill("SIGTERM");
      }
    },
    scaledWait(180_000),
  );
});

describe("the code hash reads the code folders (ddd-dispatch-context-2)", () => {
  /** A temp tree with ROOT/loops and ROOT/backlog, each with one module; FILES (path: content) on top. */
  const tree = (/** @type {Record<string, string>} */ files = {}) => {
    const r = realpathSync(tempDir("dispatch-code-"));
    put(r, { "loops/a.mjs": "1", "backlog/b.mjs": "2", ...files });
    return r;
  };
  const put = (/** @type {string} */ r, /** @type {Record<string, string>} */ files) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(r, f)), { recursive: true });
      writeFileSync(join(r, f), text);
    }
  };

  it("a TypeScript file in loops/dispatch/ changes the hash when changed, added or removed; a test, fixture or .d.ts there doesn't", () => {
    const r = tree({ "loops/dispatch/base.ts": "1" });
    try {
      const h = codeHash(r);
      put(r, { "loops/dispatch/base.ts": "11" });
      const changed = codeHash(r);
      expect(changed).not.toBe(h);
      put(r, { "loops/dispatch/run.ts": "2" });
      const added = codeHash(r);
      expect(added).not.toBe(changed);
      rmSync(join(r, "loops/dispatch/run.ts"));
      expect(codeHash(r)).toBe(changed);
      put(r, {
        "loops/dispatch/x.test.mjs": "3",
        "loops/dispatch/x-fixture.mjs": "3",
        "loops/dispatch/x.d.ts": "3",
      });
      expect(codeHash(r)).toBe(changed);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("a second code folder under loops/ and one under backlog/ count the same way, their modules too", () => {
    for (const folder of ["loops/alpha", "backlog/beta"]) {
      const r = tree({ "loops/dispatch/base.ts": "1" });
      try {
        const h = codeHash(r);
        put(r, { [`${folder}/x.ts`]: "1" });
        const added = codeHash(r);
        expect(added).not.toBe(h);
        put(r, { [`${folder}/y.mjs`]: "1" });
        const withModule = codeHash(r);
        expect(withModule).not.toBe(added);
        put(r, { [`${folder}/y.mjs`]: "2" });
        expect(codeHash(r)).not.toBe(withModule);
      } finally {
        rmSync(r, { recursive: true, force: true });
      }
    }
  });

  it("loops/shared/ counts with no TypeScript file in it", () => {
    const r = tree();
    try {
      const h = codeHash(r);
      put(r, { "loops/shared/run-group.ts": "1" });
      expect(codeHash(r)).not.toBe(h);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("a folder with no TypeScript file, or node_modules, adds nothing", () => {
    const r = tree();
    try {
      const h = codeHash(r);
      put(r, {
        "loops/notes/z.mjs": "1",
        "loops/types-only/z.d.ts": "1",
        "loops/node_modules/w.ts": "1",
        "backlog/node_modules/w.ts": "1",
      });
      expect(codeHash(r)).toBe(h);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("a tree with no code folder hashes to the flat files' value, its TypeScript files with its modules", () => {
    const r = tree({ "loops/c.ts": "3", "loops/c.test.ts": "4", "loops/c.d.ts": "5" });
    try {
      const h = createHash("sha256");
      for (const [f, text] of [
        ["loops/a.mjs", "1"],
        ["loops/c.ts", "3"],
        ["backlog/b.mjs", "2"],
      ])
        h.update(`${f}\0`).update(text).update("\0");
      expect(codeHash(r)).toBe(h.digest("hex").slice(0, 12));
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("the folders copyLoopsFolders copies from loops/ are the folders whose files change the hash", () => {
    const r = tree({
      "loops/one/x.ts": "1",
      "loops/two/x.mjs": "1",
      "loops/three/x.d.ts": "1",
      "loops/three/x.test.ts": "1",
      "loops/node_modules/x.ts": "1",
    });
    const dest = realpathSync(tempDir("dispatch-code-dest-"));
    try {
      const copied = copyLoopsFolders(dest, r).sort();
      const h = codeHash(r);
      const hashed = ["node_modules", "one", "three", "two"].filter((f) => {
        put(r, { [`loops/${f}/probe.mjs`]: "1" });
        const moved = codeHash(r) !== h;
        rmSync(join(r, "loops", f, "probe.mjs"));
        return moved;
      });
      expect(copied).toEqual(["one"]);
      expect(hashed).toEqual(copied);
    } finally {
      rmSync(r, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    }
  });
});
