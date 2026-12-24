// The inbox store's reads and writes: pushes, races, refusals, offline copies and removes, on a
// temp bare repo standing in for the private one (private-store-fixture.mjs).
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  BACKOFF_CAP_MS,
  BRANCH,
  REMOVE,
  StoreError,
  TRIES,
  WRITE_LOCK,
  backoffMs,
  cloneName,
} from "./private-store-read.ts";
import { storeFor } from "./private-store-write.ts";
import {
  FILE,
  HEAD,
  add,
  commits,
  fast,
  makeRemote,
  onRemote,
  quiet,
  remote,
  root,
  store,
  useStoreFixture,
} from "../test-support/private-store-fixture.mjs";

useStoreFixture();

describe("read and write", () => {
  it("round-trips a write through a read, on another machine too, committing only that file", () => {
    const a = store("a");
    const sha = a.write(FILE, add("first idea"), "inbox: add one");
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(onRemote("rev-parse", BRANCH)).toBe(sha);
    expect(a.read(FILE)).toBe(`${HEAD}- first idea\n`);
    expect(store("b").read(FILE)).toBe(`${HEAD}- first idea\n`);
    const next = a.write("other.md", add("elsewhere"), "inbox: other");
    expect(onRemote("diff-tree", "--no-commit-id", "--name-only", "-r", next)).toBe("other.md");
    expect(onRemote("log", "-1", "--format=%s", next)).toBe("inbox: other");
    expect(a.read(FILE)).toBe(`${HEAD}- first idea\n`);
  });

  it("keeps both lines when two clones write at once: the loser rebuilds on the new tip", () => {
    const a = store("a");
    const b = store("b");
    a.write(FILE, add("base"), "base");
    b.read(FILE);
    const logged = [];
    let raced = false;
    // b's edit runs on the tip it fetched; a pushes in between, so b's first push is refused.
    const sha = b.write(
      FILE,
      (text) => {
        if (!raced) {
          raced = true;
          a.write(FILE, add("from a"), "a's line");
        }
        return add("from b")(text);
      },
      "b's line",
      { log: (l) => logged.push(l) },
    );
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(a.read(FILE)).toBe(`${HEAD}- base\n- from a\n- from b\n`);
    expect(commits()).toBe(3);
    expect(logged).toEqual(["the inbox store moved; building the edit on its new tip"]);
  });

  /** A pre-receive hook refusing the next N pushes (all: every one), saying so on stderr. */
  const refuse = (/** @type {number | "all"} */ n) => {
    const hook = join(remote, "hooks", "pre-receive");
    const count = join(root, "refused");
    writeFileSync(count, "");
    writeFileSync(
      hook,
      n === "all"
        ? "#!/bin/sh\necho 'the store is closed' >&2\nexit 1\n"
        : `#!/bin/sh\nif [ $(wc -c < '${count}') -lt ${n} ]; then printf x >> '${count}'; exit 1; fi\n`,
    );
    chmodSync(hook, 0o755);
    onRemote("config", "core.hooksPath", join(remote, "hooks"));
  };

  it("gives no git call a stdin pipe to wait on, so a write completes (RISA-3110)", () => {
    // The hang: git hash-object -w --stdin never returned. A pipe stands in as the hang.
    const piped = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-a") },
      exec: /** @type {any} */ (
        (cmd, args, opts) => {
          if (opts.stdio?.[0] === "pipe" || opts.input !== undefined)
            throw Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" });
          return execFileSync(cmd, args, opts);
        }
      ),
    });
    piped.writeFiles(["research/a.md"], () => ({ "research/a.md": "# A\n" }), "a note", fast);
    piped.write(FILE, add("the note"), "note", fast);
    piped.write("research/a.md", () => REMOVE, "drop", fast);
    expect(onRemote("show", `${BRANCH}:${FILE}`)).toBe(`${HEAD}- the note`);
    expect(piped.readMany([FILE, "research/a.md"])).toEqual({
      [FILE]: `${HEAD}- the note\n`,
      "research/a.md": null,
    });
  });

  it("keeps a failed write's text in a file its error names, with the step it failed at (RISA-3110)", () => {
    store().write(FILE, add("base"), "base");
    const clones = join(root, "clones-b");
    const stalled = storeFor(remote, {
      env: { RISA_INBOX_STORE: clones },
      exec: /** @type {any} */ (
        (cmd, args, opts) => {
          if (args.includes("hash-object"))
            throw Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" });
          return execFileSync(cmd, args, opts);
        }
      ),
    });
    const before = onRemote("rev-parse", BRANCH);
    let message = "";
    try {
      stalled.write(FILE, add("the user's note"), "note on B-1", fast);
    } catch (e) {
      expect(e).toBeInstanceOf(StoreError);
      message = /** @type {Error} */ (e).message;
    }
    expect(message).toMatch(/at git hash-object/);
    const saved = /saved in (\S+) \(sample\.md\)/.exec(message)?.[1] ?? "";
    expect(saved.startsWith(join(clones, "unwritten"))).toBe(true);
    expect(readFileSync(join(saved, FILE), "utf8")).toBe(`${HEAD}- base\n- the user's note\n`);
    expect(readFileSync(join(saved, "commit-message.txt"), "utf8")).toBe("note on B-1\n");
    expect(onRemote("rev-parse", BRANCH)).toBe(before);
  });

  it("gives up after TRIES refused pushes, naming git's last push error and the seconds they took, with nothing written", () => {
    const a = store();
    a.write(FILE, add("base"), "base");
    refuse("all");
    let edits = 0;
    const tried = () =>
      a.write(
        FILE,
        (t) => {
          edits++;
          return add("refused")(t);
        },
        "m",
        fast,
      );
    expect(tried).toThrow(StoreError);
    expect(tried).toThrow(
      new RegExp(
        `refused ${TRIES} pushes over \\d+ s .*: ! \\[remote rejected\\] .*pre-receive hook declined.*; nothing was written`,
      ),
    );
    expect(edits).toBe(2 * TRIES);
    expect(commits()).toBe(1);
    expect(a.read(FILE)).toBe(`${HEAD}- base\n`);
    expect(existsSync(join(a.dir, WRITE_LOCK))).toBe(false);
  });

  it("waits a growing, jittered backoff between refused pushes, then lands (RISA-1295)", () => {
    const a = store();
    a.write(FILE, add("base"), "base");
    refuse(2);
    const waits = [];
    const randoms = [0.25, 0.75];
    let edits = 0;
    const sha = a.write(
      FILE,
      (t) => {
        edits++;
        return add("late")(t);
      },
      "m",
      { log: quiet, sleep: (ms) => waits.push(ms), random: () => randoms.shift() ?? 0 },
    );
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(edits).toBe(3);
    expect(waits).toEqual([250, 700]);
    expect(a.read(FILE)).toBe(`${HEAD}- base\n- late\n`);
  });

  it("doubles the backoff to a cap, the jitter adding up to as much again", () => {
    const none = { random: () => 0 };
    const most = { random: () => 0.999 };
    expect([1, 2, 3, 4, 5].map((n) => backoffMs(n, none))).toEqual([200, 400, 800, 1600, 3200]);
    expect(backoffMs(3, most)).toBe(1599);
    expect(backoffMs(TRIES - 1, most)).toBe(BACKOFF_CAP_MS);
    expect(backoffMs(20, none)).toBe(BACKOFF_CAP_MS);
    expect(backoffMs(4, { base: 0, random: () => 0.5 })).toBe(0);
  });

  it("queues two writers on one machine under its write lock: both land, neither refused", async () => {
    const clones = join(root, "clones-one");
    store("seed").write(FILE, add("base"), "base");
    const url = new URL("./private-store-write.ts", import.meta.url).href;
    // Each edit holds its fetched tip a while: without the lock, one push would be refused.
    const script = `const m = await import(${JSON.stringify(url)});
      m.storeFor(process.argv[1]).write(${JSON.stringify(FILE)}, (t) => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
        return t + "- " + process.argv[2] + "\\n";
      }, process.argv[2]);`;
    const outs = await Promise.all(
      ["one", "two"].map((who) =>
        promisify(execFile)("node", ["--input-type=module", "-e", script, remote, who], {
          env: { ...process.env, RISA_INBOX_STORE: clones },
        }),
      ),
    );
    // Under load the second may say it waits on the lock (RISA-4556); neither may be refused a push.
    for (const { stderr } of outs) expect(stderr.replace(/^waiting on .*\n/, "")).toBe("");
    expect(commits()).toBe(3);
    const text = store("check").read(FILE) ?? "";
    expect(text.startsWith(`${HEAD}- base\n`)).toBe(true);
    expect(text).toContain("- one\n");
    expect(text).toContain("- two\n");
    expect(existsSync(join(clones, cloneName(remote), WRITE_LOCK))).toBe(false);
  });

  it("lets a write inside a write on one clone run without waiting on its own lock", () => {
    const a = store();
    a.write(FILE, add("base"), "base");
    let inner = false;
    const sha = a.write(
      FILE,
      (t) => {
        if (!inner) a.write("other.md", add("inner"), "inner", fast);
        inner = true;
        return add("outer")(t);
      },
      "outer",
      fast,
    );
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(a.read("other.md")).toBe(`${HEAD}- inner\n`);
    expect(a.read(FILE)).toBe(`${HEAD}- base\n- outer\n`);
  });

  it("reads the last copy with the remote gone, and refuses a write then, naming git's error", () => {
    const a = store();
    a.write(FILE, add("kept"), "m");
    renameSync(remote, `${remote}-gone`);
    expect(a.read(FILE)).toBe(`${HEAD}- kept\n`);
    const lost = () => a.write(FILE, add("lost"), "m");
    expect(lost).toThrow(StoreError);
    expect(lost).toThrow(/couldn't fetch the inbox store \(.*\): (fatal|error): .*; nothing was written/);
  });

  it("offline, an edit that fails on the last copy is named, and the caller's input printed whole (RISA-3110)", () => {
    const a = store();
    a.write(FILE, add("kept"), "m");
    renameSync(remote, `${remote}-gone`);
    /** @type {string[]} */
    const logged = [];
    const lost = () =>
      a.write(
        FILE,
        () => {
          throw new Error("B-9: no such item");
        },
        "note on B-9",
        { ...fast, log: (line) => logged.push(line), input: "the user's note on B-9" },
      );
    expect(lost).toThrow(
      /couldn't fetch .*; nothing was written; the edit failed on the last fetched copy too \(B-9: no such item\), so the input is printed above/,
    );
    expect(logged).toContain("--- the unwritten input:\nthe user's note on B-9");
  });

  it("names the fs error when a failed write's edit can't be saved, and prints it whole (RISA-3110)", () => {
    store().write(FILE, add("base"), "base");
    const clones = join(root, "clones-c");
    const stalled = storeFor(remote, {
      env: { RISA_INBOX_STORE: clones },
      exec: /** @type {any} */ (
        (cmd, args, opts) => {
          if (args.includes("hash-object")) {
            writeFileSync(join(clones, "unwritten"), "a file where the folder goes");
            throw Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" });
          }
          return execFileSync(cmd, args, opts);
        }
      ),
    });
    /** @type {string[]} */
    const logged = [];
    const lost = () =>
      stalled.write(FILE, add("the user's note"), "note", { ...fast, log: (l) => logged.push(l) });
    expect(lost).toThrow(/at git hash-object.*couldn't be saved, so it is printed above/);
    expect(logged.some((l) => /couldn't save the unwritten edit in .*: .*(ENOTDIR|EEXIST)/.test(l))).toBe(
      true,
    );
    expect(logged).toContain(`--- ${FILE}:\n${HEAD}- base\n- the user's note\n`);
  });

  it("forgets the old tip when the remote is found empty: no stale read, and a write starts the branch", () => {
    const a = store();
    a.write(FILE, add("old"), "m");
    rmSync(remote, { recursive: true, force: true });
    makeRemote(remote);
    expect(a.read(FILE)).toBeNull();
    const sha = a.write(FILE, add("new"), "m");
    expect(onRemote("rev-list", "--parents", "-1", BRANCH)).toBe(sha);
    expect(a.read(FILE)).toBe(`${HEAD}- new\n`);
  });

  it("commits nothing for an edit that changes nothing", () => {
    const a = store();
    a.write(FILE, add("one"), "m");
    expect(a.write(FILE, (t) => t, "m")).toBeNull();
    expect(store("b").write("none.md", () => null, "m")).toBeNull();
    expect(commits()).toBe(1);
  });

  it("removes a file at the tip in one commit deleting only it; another clone then reads none", () => {
    const a = store("a");
    a.write(FILE, add("kept"), "m");
    a.write("other.md", add("gone"), "m");
    const sha = a.write("other.md", () => REMOVE, "inbox: remove other");
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(onRemote("diff-tree", "--no-commit-id", "--name-status", "-r", sha)).toBe("D\tother.md");
    const b = store("b");
    expect(b.read("other.md")).toBeNull();
    expect(b.names()).toEqual([FILE]);
    expect(b.read(FILE)).toBe(`${HEAD}- kept\n`);
  });

  it("makes no commit removing an absent file, and null still leaves a file", () => {
    const a = store();
    a.write(FILE, add("one"), "m");
    expect(a.write("absent.md", () => REMOVE, "m")).toBeNull();
    expect(a.writeFiles([FILE, "absent.md"], () => ({ [FILE]: null, "absent.md": REMOVE }), "m")).toBeNull();
    expect(commits()).toBe(1);
    expect(a.read(FILE)).toBe(`${HEAD}- one\n`);
  });

  it("removes one file and changes another in one commit", () => {
    const a = store();
    a.write(FILE, add("one"), "m");
    a.write("other.md", add("gone"), "m");
    const sha = a.writeFiles(
      [FILE, "other.md"],
      (t) => ({ [FILE]: add("two")(t[FILE]), "other.md": REMOVE }),
      "both",
    );
    expect(commits()).toBe(3);
    expect(onRemote("diff-tree", "--no-commit-id", "--name-status", "-r", sha ?? "")).toBe(
      `D\tother.md\nM\t${FILE}`,
    );
    expect(store("b").read(FILE)).toBe(`${HEAD}- one\n- two\n`);
    expect(store("b").read("other.md")).toBeNull();
  });

  it("lands a remove racing another clone's write of another file: the refused push retries", () => {
    const a = store("a");
    const b = store("b");
    a.write("other.md", add("gone"), "m");
    let raced = false;
    const sha = b.write(
      "other.md",
      () => {
        if (!raced) {
          raced = true;
          a.write(FILE, add("from a"), "a's line");
        }
        return REMOVE;
      },
      "b removes",
      fast,
    );
    expect(raced).toBe(true);
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(commits()).toBe(3);
    const c = store("c");
    expect(c.read("other.md")).toBeNull();
    expect(c.read(FILE)).toBe(`${HEAD}- from a\n`);
  });

  it("removes a folder's only file, and a later write to that folder works", () => {
    const a = store();
    a.write(FILE, add("x"), "m");
    a.write("research/x.md", () => "# X\n", "m");
    a.write("research/x.md", () => REMOVE, "m");
    expect(store("b").names()).toEqual([FILE]);
    expect(store("b").notes("research")).toEqual([]);
    a.write("research/y.md", () => "# Y\n", "m");
    expect(store("b").notes("research", { dates: false })).toEqual([{ name: "y.md", changed: "" }]);
  });

  it("makes no fetch for a read with fetch: false: the clone's last fetched copy", () => {
    const a = store("a");
    a.write(FILE, add("one"), "m");
    store("b").write(FILE, add("two"), "m");
    expect(a.read(FILE, { fetch: false })).toBe(`${HEAD}- one\n`);
    expect(a.read(FILE)).toBe(`${HEAD}- one\n- two\n`);
    expect(store("c").read(FILE, { fetch: false })).toBeNull();
    expect(existsSync(store("c").dir)).toBe(false);
  });
});
