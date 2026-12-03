// Memory through the store: a temp bare repo is the store, and two memory folders under
// two fake Claude projects folders, with two machine names and two clone folders, stand
// in for two machines. Nothing reads ~/.claude, ~/.risa or this checkout.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/config-fixture.mjs";
import { removeTemp, runGroup, tempDir } from "../loops/test-temp.mjs";
import { BRANCH, storeFor } from "./inbox-store.mjs";
import { INDEX, basePath, copyLine, memoryDir, readBase, readLocal, status, sync } from "./memory-copy.mjs";

const MODULE = new URL("./memory-copy.mjs", import.meta.url).pathname;
const BACKLOG = new URL("./backlog.mjs", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const MAIN = "/fleet/acme";
const FILE = "acme/memory.json";
const HEAD = "# Memory\n";
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {Record<string, any>} */ let config;

/** A machine's env: its own Claude folder, clones folder and name. @param {string} m */
const envOf = (m) => ({
  ...process.env,
  ...IDENTITY,
  RISA_MACHINE_CONFIG: join(root, "machine.json"),
  RISA_CLAUDE_PROJECTS: join(root, m, "projects"),
  RISA_INBOX_STORE: join(root, m, "clones"),
  RISA_MACHINE_NAME: m,
  RISA_INBOX_STORE_BACKOFF_MS: "0",
});
const mem = (/** @type {string} */ m) => memoryDir(MAIN, { env: envOf(m) });
const put = (/** @type {string} */ m, /** @type {string} */ name, /** @type {string} */ text) => {
  mkdirSync(mem(m), { recursive: true });
  writeFileSync(join(mem(m), name), text);
};
const drop = (/** @type {string} */ m, /** @type {string} */ name) => rmSync(join(mem(m), name));
const files = (/** @type {string} */ m) => readLocal(mem(m));
const run = (/** @type {string} */ m, opts = {}) =>
  sync(config, MAIN, { env: envOf(m), sleep: () => {}, ...opts });
const commits = () => {
  try {
    return Number(git(storeRemote, "rev-list", "--count", BRANCH));
  } catch {
    return 0;
  }
};
const other = () => storeFor(storeRemote, { env: envOf("other") });
/** The store's memory files. @returns {Record<string, string>} */
const stored = () => JSON.parse(other().read(FILE) ?? '{"files":{}}').files;
const line = (/** @type {string} */ name) => `- [${name}](${name}.md) — about ${name}`;
const index = (/** @type {string[]} */ ...names) => `${HEAD}${names.map((n) => `${line(n)}\n`).join("")}`;
const count = (/** @type {string} */ text, /** @type {string} */ l) =>
  text.split("\n").filter((x) => x === l).length;

beforeEach(() => {
  root = realpathSync(tempDir("memory-copy-"));
  storeRemote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", BRANCH, storeRemote]);
  Object.assign(process.env, IDENTITY);
  config = { name: "acme", inbox: { repo: storeRemote } };
});
afterEach(() => removeTemp(root));

/** A and B both holding INDEX and the fact files NAMES, synced. */
function shared(/** @type {string[]} */ ...names) {
  put("alpha", INDEX, index(...names));
  for (const n of names) put("alpha", `${n}.md`, `${n} v1\n`);
  run("alpha");
  run("beta");
}

describe("memory sync between two machines", () => {
  it("carries a file from A to B with its index line; a second sync makes no commit", () => {
    put("alpha", INDEX, index("tabs"));
    put("alpha", "tabs.md", "tabs over spaces\n");
    expect(run("alpha").status).toBe("synced");
    expect(run("beta").status).toBe("synced");
    expect(files("beta")).toEqual({ [INDEX]: index("tabs"), "tabs.md": "tabs over spaces\n" });
    expect(readBase(mem("beta"))?.files).toEqual(files("beta"));
    const before = commits();
    expect(run("alpha").commit).toBeNull();
    expect(run("beta").commit).toBeNull();
    expect(commits()).toBe(before);
    expect(readBase(mem("alpha"))?.read).toBeTruthy();
  });

  it("a change replaces the other's; a delete deletes an unchanged copy; a change outlives a delete", () => {
    shared("a", "b", "c");
    put("alpha", "a.md", "a v2\n");
    drop("alpha", "b.md");
    drop("alpha", "c.md");
    put("beta", "c.md", "c v2 from beta\n");
    run("alpha");
    run("beta");
    run("alpha");
    for (const m of ["alpha", "beta"]) {
      const f = files(m);
      expect(f["a.md"]).toBe("a v2\n");
      expect(f["b.md"]).toBeUndefined();
      expect(f["c.md"]).toBe("c v2 from beta\n");
    }
    expect(stored()["c.md"]).toBe("c v2 from beta\n");
  });

  it("a fact both changed: the first to sync stays, the second beside it, one copy line", () => {
    shared("fact");
    put("alpha", "fact.md", "alpha's fact\n");
    put("beta", "fact.md", "beta's fact\n");
    run("alpha");
    run("beta");
    run("alpha");
    const copy = "fact.beta.md";
    const copyIdx = copyLine("fact", "beta", copy);
    expect(stored()["fact.md"]).toBe("alpha's fact\n");
    for (const m of ["alpha", "beta"]) {
      const f = files(m);
      expect(f["fact.md"]).toBe("alpha's fact\n");
      expect(f[copy]).toBe("beta's fact\n");
      expect(count(f[INDEX], copyIdx)).toBe(1);
    }
  });

  it("a copy a session folded in leaves every side, and status stops listing it", () => {
    shared("fact");
    put("alpha", "fact.md", "alpha's fact\n");
    put("beta", "fact.md", "beta's fact\n");
    run("alpha");
    run("beta");
    run("alpha");
    const copy = "fact.beta.md";
    expect(status(config, MAIN, { env: envOf("alpha") }).copies).toEqual([copy]);
    // The session's part: merge by hand, delete the copy and its line.
    put("alpha", "fact.md", "alpha's fact\nbeta's fact\n");
    drop("alpha", copy);
    put("alpha", INDEX, index("fact"));
    run("alpha");
    run("beta");
    for (const f of [files("alpha"), files("beta"), stored()]) {
      expect(f[copy]).toBeUndefined();
      expect(f[INDEX]).toBe(index("fact"));
      expect(f["fact.md"]).toBe("alpha's fact\nbeta's fact\n");
    }
    expect(status(config, MAIN, { env: envOf("alpha") }).copies).toEqual([]);
    expect(status(config, MAIN, { env: envOf("beta") }).copies).toEqual([]);
  });

  it("index lines added on both sides land on both, each once; a removed line stays removed", () => {
    shared("old");
    put("alpha", INDEX, `${HEAD}${line("x")}\n`); // drops "old", adds x
    put("beta", INDEX, `${index("old")}${line("y")}\n`);
    run("alpha");
    run("beta");
    run("alpha");
    for (const m of ["alpha", "beta"]) {
      const text = files(m)[INDEX];
      expect(count(text, line("x"))).toBe(1);
      expect(count(text, line("y"))).toBe(1);
      expect(count(text, line("old"))).toBe(0);
    }
  });

  it("with no base: equal files change nothing, differing ones conflict, the index unites", () => {
    put("alpha", INDEX, index("same", "x"));
    put("alpha", "same.md", "one text\n");
    put("alpha", "diff.md", "alpha's\n");
    put("beta", INDEX, index("same", "y"));
    put("beta", "same.md", "one text\n");
    put("beta", "diff.md", "beta's\n");
    run("alpha");
    run("beta");
    run("alpha");
    for (const m of ["alpha", "beta"]) {
      const f = files(m);
      expect(f["same.md"]).toBe("one text\n");
      expect(f["diff.md"]).toBe("alpha's\n");
      expect(f["diff.beta.md"]).toBe("beta's\n");
      for (const n of ["same", "x", "y"]) expect(count(f[INDEX], line(n))).toBe(1);
      expect(Object.keys(f).filter((n) => n.startsWith("MEMORY."))).toEqual([INDEX]);
    }
  });

  it("a local file a session changed during the sync keeps the change, then goes up merged", () => {
    shared("a");
    put("alpha", INDEX, index("a", "x"));
    run("alpha");
    const oldIndex = index("a");
    const r = run("beta", { beforeLocal: () => put("beta", INDEX, index("a", "y")) });
    expect(r.kept).toEqual([INDEX]);
    expect(files("beta")[INDEX]).toBe(index("a", "y"));
    expect(readBase(mem("beta"))?.files[INDEX]).toBe(oldIndex);
    run("beta");
    for (const f of [files("beta"), stored()]) {
      expect(count(f[INDEX], line("x"))).toBe(1);
      expect(count(f[INDEX], line("y"))).toBe(1);
    }
  });

  it("a push that loses to another machine's reruns the merge on the fresh store", () => {
    shared("old");
    put("alpha", "mine.md", "mine\n");
    let attempts = 0;
    const r = run("alpha", {
      onEdit: (/** @type {number} */ n) => {
        attempts = n;
        if (n !== 1) return;
        other().write(
          FILE,
          (text) => {
            const f = JSON.parse(/** @type {string} */ (text)).files;
            delete f["old.md"];
            f["theirs.md"] = "theirs\n";
            return JSON.stringify({ files: f });
          },
          "the other machine",
          { log: () => {} },
        );
      },
    });
    expect(r.status).toBe("synced");
    expect(attempts).toBe(2);
    for (const f of [files("alpha"), stored()]) {
      expect(f["mine.md"]).toBe("mine\n");
      expect(f["theirs.md"]).toBe("theirs\n");
      expect(f["old.md"]).toBeUndefined();
    }
  });
});

describe("memory sync's lock", () => {
  it("two syncs started together run one after the other and lose no file", () => {
    put("alpha", "a.md", "a\n");
    run("alpha");
    put("beta", "b.md", "b\n");
    const late = join(mem("beta"), "late.md");
    // Each holds the lock a while; the first to hold it writes late.md after its read.
    const script = `
      import { existsSync, writeFileSync } from "node:fs";
      import { sync } from ${JSON.stringify(MODULE)};
      const [config, main, late] = [JSON.parse(process.argv[1]), process.argv[2], process.argv[3]];
      const r = sync(config, main, { beforeLocal: () => {
        if (existsSync(late)) return;
        writeFileSync(late, "late\\n");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      } });
      console.log(r.status);`;
    const child = `node --input-type=module -e "$S" "$C" "$M" "$L"`;
    const r = runGroup("bash", ["-c", `${child} & ${child} & wait`], {
      encoding: "utf8",
      env: { ...envOf("beta"), S: script, C: JSON.stringify(config), M: MAIN, L: late },
    });
    expect(r.stdout.trim().split("\n"), String(r.stderr)).toEqual(["synced", "synced"]);
    expect(stored()["late.md"]).toBe("late\n");
    expect(files("beta")).toMatchObject({ "a.md": "a\n", "b.md": "b\n", "late.md": "late\n" });
    expect(existsSync(join(dirname(mem("beta")), "memory.risa-lock"))).toBe(false);
  });

  it("takes over a lock a dead process left", () => {
    put("alpha", "a.md", "a\n");
    const dead = spawnSync("true").pid;
    writeFileSync(join(dirname(mem("alpha")), "memory.risa-lock"), `${dead}\n`);
    expect(run("alpha").status).toBe("synced");
    expect(stored()["a.md"]).toBe("a\n");
  });
});

describe("memory sync's refusals and bounds", () => {
  it("no store: no-store; off: off; an unreachable store throws and changes nothing", () => {
    put("alpha", "a.md", "a\n");
    expect(sync({ name: "acme" }, MAIN, { env: envOf("alpha") }).status).toBe("no-store");
    expect(existsSync(basePath(mem("alpha")))).toBe(false);
    expect(run("alpha", { env: { ...envOf("alpha"), RISA_MEMORY_SYNC: "off" } }).status).toBe("off");
    expect(commits()).toBe(0);

    run("alpha");
    const base = readFileSync(basePath(mem("alpha")), "utf8");
    put("alpha", "b.md", "b\n");
    config = { name: "acme", inbox: { repo: join(root, "missing.git") } };
    expect(() => run("alpha")).toThrow();
    expect(files("alpha")).toEqual({ "a.md": "a\n", "b.md": "b\n" });
    expect(readFileSync(basePath(mem("alpha")), "utf8")).toBe(base);
  });

  it("never sends a subfolder or a non-.md file, and writes only .md files into the folder", () => {
    put("alpha", "a.md", "a\n");
    put("alpha", "notes.txt", "not memory\n");
    mkdirSync(join(mem("alpha"), "sub.md"));
    writeFileSync(join(mem("alpha"), "sub.md", "deep.md"), "deep\n");
    run("alpha");
    expect(Object.keys(stored())).toEqual(["a.md"]);
    other().write(
      FILE,
      (text) => {
        const f = JSON.parse(/** @type {string} */ (text)).files;
        Object.assign(f, { "evil.txt": "x\n", "../up.md": "x\n", "sub/x.md": "x\n" });
        return JSON.stringify({ files: f });
      },
      "odd names",
      { log: () => {} },
    );
    run("beta");
    expect(readdirSync(mem("beta"))).toEqual(["a.md"]);
    expect(existsSync(join(root, "beta", "projects", "up.md"))).toBe(false);
    expect(Object.keys(stored())).toContain("evil.txt");
  });
});

describe("backlog memory", () => {
  it("sync --quiet prints nothing; status names what a sync would take", () => {
    const dir = join(root, "acme");
    execFileSync("git", ["init", "-q", "-b", "dev", dir]);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["core.hooksPath", "/dev/null"],
      ["commit.gpgsign", "false"],
    ])
      git(dir, "config", k, v);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...fixture, name: "acme", inbox: { repo: storeRemote } }, null, 2),
    );
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const cli = (/** @type {string} */ m, /** @type {string[]} */ args) => {
      const r = spawnSync("node", [BACKLOG, "memory", ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { ...envOf(m), RISA_CONFIG: join(dir, "risa.json"), BACKLOG_BY: "", BACKLOG_PICKUP: "off" },
      });
      return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
    };
    const at = (/** @type {string} */ m) => memoryDir(dir, { env: envOf(m) });
    mkdirSync(at("alpha"), { recursive: true });
    writeFileSync(join(at("alpha"), "a.md"), "a\n");
    expect(cli("alpha", ["sync", "--quiet"])).toMatchObject({ status: 0, out: "" });
    const s = cli("beta", ["status"]);
    expect(s.status, s.err).toBe(0);
    expect(s.out).toContain("a.md");
    expect(existsSync(at("beta"))).toBe(false);
  });
});
