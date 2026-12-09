// The inbox store: a temp bare repo stands in for the private one, and each clone's
// folder is the test's own (RISA_INBOX_STORE), never ~/.risa.
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { removeTemp, tempDir } from "../loops/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../loops/sample-project/repo.mjs";
import {
  BACKOFF_CAP_MS,
  BRANCH,
  REMOVE,
  StoreError,
  TRIES,
  WRITE_LOCK,
  backoffMs,
  cloneName,
  findStoreRepo,
  storeFor,
  storeProjectList,
  storeProjects,
  storeRoot,
} from "./inbox-store.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const FILE = "sample.md";
const HEAD = "# Inbox\n";

/** @type {string} */ let root;
/** @type {string} */ let remote;
const saved = { ...process.env };
const quiet = () => {};
/** No wait between refused pushes. */
const fast = { log: quiet, sleep: () => {} };

/** A store with its clone in its own folder (a machine of its own). */
const store = (name = "a") => storeFor(remote, { env: { RISA_INBOX_STORE: join(root, `clones-${name}`) } });
/** A line added at the end of the file (a new file: the heading first). */
const add = (line) => (text) => `${text ?? HEAD}- ${line}\n`;
const onRemote = (...args) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
const commits = () => Number(onRemote("rev-list", "--count", BRANCH));

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("inbox-store-"));
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  removeTemp(root);
});

describe("the store's clone", () => {
  it("is under ~/.risa/inbox-store, or the folder RISA_INBOX_STORE names, made on first use", () => {
    expect(storeRoot({ HOME: "/home/x" })).toBe("/home/x/.risa/inbox-store");
    expect(storeRoot({ HOME: "/home/x", RISA_INBOX_STORE: "/s" })).toBe("/s");
    expect(cloneName("git@github.com:me/ideas.git")).toMatch(/^github\.com-me-ideas-[0-9a-f]{8}$/);
    expect(cloneName("https://github.com/me/ideas.git")).toMatch(/^github\.com-me-ideas-[0-9a-f]{8}$/);
    const s = store();
    expect(s.dir.startsWith(join(root, "clones-a"))).toBe(true);
    expect(existsSync(s.dir)).toBe(false);
    expect(s.read(FILE)).toBeNull();
    expect(existsSync(join(s.dir, "HEAD"))).toBe(true);
  });

  it("gives URLs that fold to one safe name clones of their own (a hash of the URL)", () => {
    const [a, b] = ["git@github.com:a/b-c.git", "git@github.com:a-b/c.git"];
    expect(cloneName(a).replace(/-[0-9a-f]{8}$/, "")).toBe(cloneName(b).replace(/-[0-9a-f]{8}$/, ""));
    expect(cloneName(a)).not.toBe(cloneName(b));
    expect(cloneName(a)).toBe(cloneName(a));
  });

  it("works from a relative RISA_INBOX_STORE: the clone and its temp index are at absolute paths", () => {
    const rel = relative(process.cwd(), join(root, "clones-rel"));
    expect(isAbsolute(rel)).toBe(false);
    const s = storeFor(remote, { env: { RISA_INBOX_STORE: rel } });
    expect(s.dir).toBe(join(root, "clones-rel", cloneName(remote)));
    expect(s.write(FILE, add("relative"), "m")).toMatch(/^[0-9a-f]{40}$/);
    expect(s.read(FILE)).toBe(`${HEAD}- relative\n`);
  });

  it("ends on one clone when processes make it at once: each loser uses the winner's", async () => {
    const clones = join(root, "clones-race");
    const url = new URL("./inbox-store.mjs", import.meta.url).href;
    const script = `const m = await import(${JSON.stringify(url)}); console.log(String(m.storeFor(process.argv[1]).read(${JSON.stringify(FILE)})));`;
    store("seed").write(FILE, add("seen"), "m");
    const outs = await Promise.all(
      Array.from({ length: 6 }, () =>
        promisify(execFile)("node", ["--input-type=module", "-e", script, remote], {
          env: { ...process.env, RISA_INBOX_STORE: clones },
        }),
      ),
    );
    for (const { stdout } of outs) expect(stdout).toBe(`${HEAD}- seen\n\n`);
    expect(readdirSync(clones)).toEqual([cloneName(remote)]);
  });

  it("refuses a file that is a path past one folder: two folders, .., a leading slash", () => {
    for (const bad of ["a/b/c.md", "../x.md", "/x.md", "research/../x.md", "research/"])
      expect(() => store().read(bad)).toThrow(StoreError);
    expect(() => store().write("a/b/c.md", add("x"), "m")).toThrow(StoreError);
    expect(() => store().notes("..")).toThrow(StoreError);
  });
});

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

  it("gives up after TRIES refused pushes, naming git's last push error, with nothing written", () => {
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
        `refused ${TRIES} pushes.*: ! \\[remote rejected\\] .*pre-receive hook declined.*; nothing was written`,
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
    const url = new URL("./inbox-store.mjs", import.meta.url).href;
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
    for (const { stderr } of outs) expect(stderr).toBe("");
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
    execFileSync("git", ["init", "-q", "--bare", remote]);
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

describe("a folder of notes (research)", () => {
  const note = (text) => () => text;
  /** The commit date git gives a commit on the remote. */
  const dateOf = (sha) => onRemote("log", "-1", "--format=%cs", sha);

  it("reads and writes a folder path, the commit changing only that path", () => {
    const a = store();
    a.write(FILE, add("inbox"), "m");
    const sha = a.write("research/a.md", note("# A\n"), "research: a");
    expect(onRemote("diff-tree", "--no-commit-id", "--name-only", "-r", sha)).toBe("research/a.md");
    expect(a.read("research/a.md")).toBe("# A\n");
    expect(store("b").read("research/a.md")).toBe("# A\n");
    expect(a.read(FILE)).toBe(`${HEAD}- inbox\n`);
  });

  it("lists the folder's notes sorted, each with its last commit's date", () => {
    const a = store();
    const b1 = a.write("research/b.md", note("# B\n"), "b");
    const a1 = a.write("research/a.md", note("# A\n"), "a");
    a.write("research/skip.txt", note("x"), "not a note");
    a.write("other/c.md", note("# C\n"), "elsewhere");
    expect(store("b").notes("research")).toEqual([
      { name: "a.md", changed: dateOf(a1) },
      { name: "b.md", changed: dateOf(b1) },
    ]);
    expect(dateOf(a1)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("dates each note by its own last commit, in a bounded number of git calls (RISA-2786)", () => {
    const a = store();
    const on = (day, file, text) => {
      process.env.GIT_COMMITTER_DATE = `${day}T12:00:00Z`;
      a.write(file, note(text), "m");
    };
    try {
      on("2026-01-01", "research/a.md", "# A\n");
      on("2026-02-01", "research/b.md", "# B\n");
      on("2026-03-01", "research/a.md", "# A2\n");
      on("2026-04-01", "risa.md", "x\n");
      on("2026-05-01", "research/c.txt", "x");
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    store("b").notes("research");
    /** @type {string[][]} */
    const calls = [];
    const counted = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-b") },
      exec: /** @type {any} */ ((cmd, args, opts) => (calls.push(args), execFileSync(cmd, args, opts))),
    });
    expect(counted.notes("research", { fetch: false })).toEqual([
      { name: "a.md", changed: "2026-03-01" },
      { name: "b.md", changed: "2026-02-01" },
    ]);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("lists none for an empty store, a store with no such folder, or no clone with fetch: false", () => {
    expect(store().notes("research")).toEqual([]);
    store().write(FILE, add("x"), "m");
    expect(store().notes("research")).toEqual([]);
    store().write("research/a.md", note("# A\n"), "a");
    expect(store("c").notes("research", { fetch: false })).toEqual([]);
    expect(existsSync(store("c").dir)).toBe(false);
  });

  it("reads many notes in one batch as one read each gives them, in a bounded number of git calls (RISA-2786)", () => {
    const files = Array.from({ length: 40 }, (_, i) => `research/n${String(i).padStart(2, "0")}.md`);
    // Multibyte text and a note with no last newline: the batch splits git's output by
    // byte sizes, so a character count would cut the next note short.
    const textOf = (f, i) => (i % 3 ? `# Note ${i} · café ✓\n\nbody ${f}\n` : `no heading ${i} ✓`);
    store().writeFiles(
      files,
      () => Object.fromEntries(files.map((f, i) => [f, textOf(f, i)])),
      "notes",
      fast,
    );
    store().write(FILE, add("x"), "m");
    const asked = [...files, "research/missing.md", FILE];
    const one = store("b");
    one.read(FILE);
    const each = Object.fromEntries(asked.map((f) => [f, one.read(f, { fetch: false })]));
    /** @type {string[][]} */
    const calls = [];
    const counted = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-b") },
      exec: /** @type {any} */ ((cmd, args, opts) => (calls.push(args), execFileSync(cmd, args, opts))),
    });
    const batch = counted.readMany(asked, { fetch: false });
    expect(batch).toEqual(each);
    expect(batch["research/n03.md"]).toBe(textOf("research/n03.md", 3));
    expect(batch["research/missing.md"]).toBeNull();
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(store("c").readMany(files, { fetch: false })).toEqual(
      Object.fromEntries(files.map((f) => [f, null])),
    );
  });

  it("reads a batch whose missing path holds a space, keeping the files around it intact (RISA-2801)", () => {
    store().writeFiles(
      ["research/a.md", "research/b.md"],
      () => ({ "research/a.md": "# A\n", "research/b.md": "# B\n" }),
      "notes",
      fast,
    );
    store().write(FILE, add("x"), "m");
    // checkFile refuses a space, so the exec seam puts one into the batch's input: git
    // answers `<rev>:research/no such.md missing`, three words like a found object's header.
    const spaced = storeFor(remote, {
      env: { RISA_INBOX_STORE: join(root, "clones-b") },
      exec: /** @type {any} */ (
        (cmd, args, opts) =>
          execFileSync(
            cmd,
            args,
            args.includes("--batch")
              ? {
                  ...opts,
                  input: readFileSync(opts.stdio[0], "utf8").replace(
                    "research/no_such.md",
                    "research/no such.md",
                  ),
                  stdio: ["pipe", "pipe", "pipe"],
                }
              : opts,
          )
      ),
    });
    spaced.read(FILE);
    const asked = ["research/a.md", "research/no_such.md", "research/b.md"];
    expect(spaced.readMany(asked, { fetch: false })).toEqual({
      "research/a.md": "# A\n",
      "research/no_such.md": null,
      "research/b.md": "# B\n",
    });
  });

  it("leaves the folder out of files(): a note is never an inbox", () => {
    const a = store();
    a.write("risa.md", add("x"), "m");
    a.write("research/a.md", note("# A\n"), "a");
    expect(a.files()).toEqual(["risa.md"]);
  });
});

describe("finding the store", () => {
  it("counts two clones of one URL as one store (RISA-1067)", () => {
    const clones = join(root, "clones-a");
    const env = { RISA_INBOX_STORE: clones, RISA_MACHINE_CONFIG: join(root, "no-machine.json") };
    store("a").read(FILE);
    cpSync(join(clones, cloneName(remote)), join(clones, "an-older-name"), { recursive: true });
    expect(readdirSync(clones)).toHaveLength(2);
    expect(findStoreRepo({ env })).toBe(remote);
    storeFor(join(root, "other.git"), { env }).read(FILE);
    expect(() => findStoreRepo({ env })).toThrow(/holds 2 clones/);
  });
});

describe("the store's projects, a repo with the folder-form config (RISA-1108)", () => {
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  /** A folder at ROOT/DIR with CONFIG in each of FORMS (risa.json, .risa/config.json). */
  const repoWith = (/** @type {string} */ dir, /** @type {Record<string, any>} */ config, forms) => {
    const path = join(root, dir);
    mkdirSync(join(path, ".risa"), { recursive: true });
    for (const form of forms) writeFileSync(join(path, form), JSON.stringify(config));
    return path;
  };

  it("lists it by its folder-form file, beside a risa.json repo, leaving out one with none or both", () => {
    const folder = repoWith(
      "folder",
      { ...sample, name: "folder-app", inbox: { repo: remote, file: "folder.md" } },
      [".risa/config.json"],
    );
    const file = repoWith("file", { ...sample, name: "file-app", inbox: { repo: remote } }, ["risa.json"]);
    const none = repoWith("none", {}, []);
    const both = repoWith("both", { ...sample, name: "both-app", inbox: { repo: remote } }, [
      "risa.json",
      ".risa/config.json",
    ]);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [none, folder, both, file].map((p) => ({ path: p })) }));
    const env = { RISA_MACHINE_CONFIG: machine, RISA_INBOX_STORE: join(root, "clones-p") };
    const got = storeProjects({ env }).map(({ config, ...p }) => ({ ...p, config: config.name }));
    expect(got).toEqual([
      {
        name: "folder-app",
        file: "folder.md",
        repo: remote,
        main: folder,
        configPath: join(folder, ".risa", "config.json"),
        config: "folder-app",
      },
      {
        name: "file-app",
        file: "file-app.md",
        repo: remote,
        main: file,
        configPath: join(file, "risa.json"),
        config: "file-app",
      },
    ]);
    expect(storeProjectList(remote, { env })).toEqual([
      { project: "folder", name: "folder-app", main: folder },
      { project: "file-app", name: "file-app", main: file },
    ]);
  });
});
