// Retiring a project's memory: a temp bare repo is the store, and two fake Claude
// projects folders, two clone folders and two machine names stand in for two machines,
// as memory-copy.test.mjs sets them up. Nothing reads ~/.claude, ~/.risa or this checkout.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { prefsHome as homeOf } from "../roles/prefs-home.ts";
import { INDEX, copyLine, memoryDir, readLocal, sync } from "./memory-copy.ts";
import { memoryNotice, retire, undo } from "./memory-retire.ts";
import { memoryRetired } from "./memory-retired.ts";

/** Where the preferences live, as the front says it. @param {{ env?: any, fetch?: boolean }} o */
const prefsHome = (o) => homeOf(config, o);
const READER = new URL("./memory-retired.ts", import.meta.url).pathname;
const BACKLOG = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const MAIN = "/fleet/acme";
const FILE = "acme/memory.json";
const MARKER = "acme/memory-retired.json";
const PREFS = "acme/preferences.md";
const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args, opts = {}) => {
  const r = runGroup(cmd, args, { encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => sh("git", ["-C", cwd, ...a]);
const sha = (/** @type {string} */ t) => createHash("sha256").update(t).digest("hex");

/** @type {string} */ let root;
/** @type {string} */ let storeRemote;
/** @type {Record<string, any>} */ let config;

const envOf = (/** @type {string} */ m) => ({
  ...process.env,
  ...IDENTITY,
  RISA_MACHINE_CONFIG: join(root, "machine.json"),
  RISA_CLAUDE_PROJECTS: join(root, m, "projects"),
  RISA_INBOX_STORE: join(root, m, "clones"),
  RISA_MACHINE_NAME: m,
  RISA_INBOX_STORE_BACKOFF_MS: "0",
  HOME: join(root, m, "home"),
});
const mem = (/** @type {string} */ m) => memoryDir(MAIN, { env: envOf(m) });
const put = (/** @type {string} */ m, /** @type {string} */ name, /** @type {string} */ text) => {
  mkdirSync(mem(m), { recursive: true });
  writeFileSync(join(mem(m), name), text);
};
const files = (/** @type {string} */ m) => readLocal(mem(m));
const syncOn = (/** @type {string} */ m) => sync(config, MAIN, { env: envOf(m), sleep: () => {} });
const retireOn = (/** @type {string} */ m, opts = {}) =>
  retire(config, MAIN, { env: envOf(m), prefsHome, sleep: () => {}, ...opts });
const noticeOn = (/** @type {string} */ m) => memoryNotice(config, { env: envOf(m), prefsHome });
const commits = () => {
  try {
    return Number(git(storeRemote, "rev-list", "--count", BRANCH));
  } catch {
    return 0;
  }
};
const other = () => storeFor(storeRemote, { env: envOf("other") });
/** Machine M's clone fetched: what its next no-fetch read sees. */
const fetchOn = (/** @type {string} */ m) => storeFor(storeRemote, { env: envOf(m) }).read(FILE);
const marker = () => JSON.parse(other().read(MARKER) ?? "null");
const storeWrite = (/** @type {string} */ file, /** @type {string} */ text) =>
  other().write(file, () => text, `write ${file}`, { log: () => {} });
const line = (/** @type {string} */ n) => `- [${n}](${n}.md) — about ${n}`;
const index = (/** @type {string[]} */ ...names) => `# Memory\n${names.map((n) => `${line(n)}\n`).join("")}`;

beforeEach(() => {
  root = realpathSync(tempDir("memory-retire-"));
  storeRemote = join(root, "store.git");
  sh("git", ["init", "-q", "--bare", "-b", BRANCH, storeRemote]);
  Object.assign(process.env, IDENTITY);
  config = { name: "acme", inbox: { repo: storeRemote, planning: true } };
  storeWrite(PREFS, "# Preferences\n");
});
afterEach(() => {
  vi.restoreAllMocks();
  removeTemp(root);
});

/** A holding INDEX and the entries NAMES, synced; B synced too. */
function shared(/** @type {string[]} */ ...names) {
  put("alpha", INDEX, index(...names));
  for (const n of names) put("alpha", `${n}.md`, `${n} v1\n`);
  syncOn("alpha");
  syncOn("beta");
}

describe("retire", () => {
  it("writes the marker in one store commit; B reads it only once it fetched", () => {
    shared("tabs", "style");
    fetchOn("beta");
    const before = commits();
    const at = new Date("2026-12-01T10:00:00.000Z");
    const r = retireOn("alpha", { now: () => at });
    expect(r.status, r.lines.join("\n")).toBe("retired");
    expect(commits()).toBe(before + 1);
    const m = marker();
    expect(m.by).toBe("alpha");
    expect(m.at).toBe(at.toISOString());
    expect(Object.keys(m.files)).toEqual([INDEX, "style.md", "tabs.md"]);
    expect(m.files["tabs.md"]).toBe(sha("tabs v1\n"));
    expect(memoryRetired(config, { env: envOf("beta") })).toBeNull();
    fetchOn("beta");
    expect(memoryRetired(config, { env: envOf("beta") })?.at).toBe(at.toISOString());
  });

  it("refuses with no store, and with the preferences a repo file, writing nothing", () => {
    shared("a");
    const before = commits();
    expect(retire({ name: "acme" }, MAIN, { env: envOf("alpha"), prefsHome }).status).toBe("refused");
    config = { name: "acme", inbox: { repo: storeRemote } };
    expect(retireOn("alpha").why).toMatch(/preferences/);
    config = { name: "acme", inbox: { repo: storeRemote, planning: true, file: "beta-proj.md" } };
    expect(retireOn("alpha").why).toMatch(/preferences/);
    expect(commits()).toBe(before);
    expect(other().read(MARKER)).toBeNull();
  });

  it("refuses with sync off, the memory lock held, or the store unreachable", () => {
    shared("a");
    const before = commits();
    const off = retireOn("alpha", { env: { ...envOf("alpha"), RISA_MEMORY_SYNC: "off" } });
    expect(off.status).toBe("refused");
    expect(off.why).toMatch(/off/);
    // A live holder (this process) keeps the lock; the wait runs on a clock the sleep moves.
    writeFileSync(join(dirname(mem("alpha")), "memory.risa-lock"), `${process.pid}\n`);
    const real = Date.now;
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
    const busy = retireOn("alpha", { sleep: (/** @type {number} */ ms) => void (skew += ms) });
    expect(busy.why).toMatch(/busy/);
    vi.restoreAllMocks();
    rmSync(join(dirname(mem("alpha")), "memory.risa-lock"));
    expect(commits()).toBe(before);
    rmSync(storeRemote, { recursive: true });
    expect(retireOn("alpha").status).toBe("refused");
  });

  it("refuses when the marker's write fails after a sync that worked", () => {
    shared("a");
    const before = commits();
    // The store takes fetches but refuses every push; the sync has nothing to send.
    writeFileSync(join(storeRemote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = retireOn("alpha");
    expect(r.status).toBe("refused");
    expect(r.why).toMatch(/write failed/);
    expect(commits()).toBe(before);
    expect(other().read(MARKER)).toBeNull();
  });

  it("refuses while a conflict copy is open, naming it, even one pushed after the last fetch", () => {
    shared("fact");
    put("alpha", "fact.md", "alpha's\n");
    put("beta", "fact.md", "beta's\n");
    syncOn("alpha");
    syncOn("beta");
    const before = commits();
    const r = retireOn("alpha");
    expect(r.status).toBe("refused");
    expect(r.why).toContain("fact.beta.md");
    expect(commits()).toBe(before); // the sync only takes the copy: no commit, no marker
    expect(other().read(MARKER)).toBeNull();
  });

  it("refuses for a conflict copy another machine pushed after this machine's last sync", () => {
    shared("fact");
    const copy = "fact.gamma.md";
    const all = { ...files("alpha"), [copy]: "gamma's\n" };
    all[INDEX] = `${all[INDEX]}${copyLine("fact", "gamma", copy)}\n`;
    storeWrite(FILE, JSON.stringify({ files: all }));
    const late = retireOn("alpha");
    expect(late.status).toBe("refused");
    expect(late.why).toContain(copy);
    expect(other().read(MARKER)).toBeNull();
  });

  it("a second run with nothing new: already; late entries: noticed, pulled in, then marked", () => {
    shared("a", "b");
    expect(retireOn("alpha").status).toBe("retired");
    let before = commits();
    expect(retireOn("alpha").status).toBe("already");
    expect(commits()).toBe(before);
    const first = marker();

    put("beta", "new.md", "new\n");
    put("beta", "a.md", "a v2\n");
    put("beta", INDEX, `${index("a", "b")}${line("new")}\n`);
    syncOn("beta");
    fetchOn("alpha");
    const notice = noticeOn("alpha") ?? "";
    for (const name of ["new.md", "a.md", INDEX]) expect(notice).toContain(name);
    expect(notice).not.toContain("b.md");

    before = commits();
    expect(retireOn("alpha").status).toBe("already");
    expect(marker()).toEqual(first);
    expect(files("alpha")["new.md"]).toBe("new\n");
    expect(commits()).toBe(before);
    const again = retireOn("alpha");
    expect(again.status).toBe("added");
    expect(commits()).toBe(before + 1);
    expect(marker().files["new.md"]).toBe(sha("new\n"));
    expect(noticeOn("alpha")).toBeNull();
  });

  it("an entry pushed after A's last sync and before A's retire is left out and noticed", () => {
    shared("a");
    put("beta", "late.md", "late\n");
    syncOn("beta");
    expect(retireOn("alpha").status).toBe("retired");
    expect(Object.keys(marker().files)).not.toContain("late.md");
    expect(noticeOn("alpha")).toContain("late.md");
  });

  it("leaves the memory files and the store's memory file byte for byte as they were", () => {
    shared("a", "b");
    const local = files("alpha");
    const stored = other().read(FILE);
    retireOn("alpha");
    undo(config, { env: envOf("alpha") });
    expect(files("alpha")).toEqual(local);
    expect(other().read(FILE)).toBe(stored);
  });
});

describe("undo", () => {
  it("rewrites the marker as undone; a second undo says none", () => {
    shared("a");
    retireOn("alpha");
    const before = commits();
    expect(undo(config, { env: envOf("alpha") }).status).toBe("undone");
    expect(commits()).toBe(before + 1);
    expect(marker().undone).toBeTruthy();
    expect(memoryRetired(config, { env: envOf("alpha"), fetch: true })).toBeNull();
    expect(undo(config, { env: envOf("alpha") }).status).toBe("none");
    expect(commits()).toBe(before + 1);
  });
});

describe("memoryNotice", () => {
  it("counts the store's entries, not the local folder's", () => {
    storeWrite(
      FILE,
      JSON.stringify({ files: { [INDEX]: index("a"), "a.md": "a\n", "b.md": "b\n", "c.md": "c\n" } }),
    );
    fetchOn("alpha");
    expect(noticeOn("alpha")).toMatch(/\b3 entries\b/);
    expect(noticeOn("alpha")).toContain("memory retire");
  });

  it("shows an index with text and no entries; says the preferences come first", () => {
    storeWrite(FILE, JSON.stringify({ files: { [INDEX]: "# Memory\n- a rule\n" } }));
    fetchOn("alpha");
    expect(noticeOn("alpha")).toContain("index");
    config = { name: "acme", inbox: { repo: storeRemote } };
    expect(noticeOn("alpha")).toMatch(/preferences/);
  });

  it("null with no memory file, an empty one, retired with nothing new, or no clone", () => {
    fetchOn("alpha");
    expect(noticeOn("alpha")).toBeNull();
    storeWrite(FILE, JSON.stringify({ files: {} }));
    fetchOn("alpha");
    expect(noticeOn("alpha")).toBeNull();
    shared("a");
    retireOn("alpha");
    expect(noticeOn("alpha")).toBeNull();
    rmSync(storeRemote, { recursive: true });
    expect(noticeOn("gamma")).toBeNull();
  });
});

describe("memoryNotice on a hand-broken memory file (RISA-3612, RISA-3615)", () => {
  it("drops a numeric entry text and still notices the string entries", () => {
    shared("a");
    retireOn("alpha");
    const stored = JSON.parse(other().read(FILE) ?? "{}");
    storeWrite(FILE, JSON.stringify({ files: { ...stored.files, "b.md": 7, "late.md": "late\n" } }));
    fetchOn("alpha");
    const notice = noticeOn("alpha");
    expect(notice).toContain("late.md");
    expect(notice).not.toContain("b.md");
  });

  it("a memory.json that is not an object: null, said in one stderr line", () => {
    storeWrite(FILE, "42\n");
    fetchOn("alpha");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(noticeOn("alpha")).toBeNull();
    expect(said).toHaveBeenCalledTimes(1);
  });
});

describe("memoryRetired", () => {
  it("reads the last fetched marker with the remote gone", () => {
    shared("a");
    retireOn("alpha");
    rmSync(storeRemote, { recursive: true });
    expect(memoryRetired(config, { env: envOf("alpha") })?.by).toBe("alpha");
    expect(memoryRetired(config, { env: envOf("gamma") })).toBeNull();
  });

  it("answers as a child process by exit code, for both config forms, printing nothing", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const proj = join(root, "proj");
    const folderForm = join(root, "proj2");
    mkdirSync(join(folderForm, ".risa"), { recursive: true });
    mkdirSync(proj, { recursive: true });
    const cfg = { ...fixture, name: "acme", inbox: { repo: storeRemote, planning: true } };
    writeFileSync(join(proj, "risa.json"), JSON.stringify(cfg));
    writeFileSync(join(folderForm, ".risa", "config.json"), JSON.stringify(cfg));
    const ask = (/** @type {string[]} */ ...args) => {
      const r = runGroup("node", [READER, ...args], { encoding: "utf8", env: envOf("alpha") });
      expect(`${r.stdout}${r.stderr}`).toBe("");
      return r.status;
    };
    expect(ask(proj)).toBe(2);
    expect(ask(folderForm)).toBe(2);
    shared("a");
    retireOn("alpha");
    expect(ask(proj)).toBe(0);
    expect(ask(folderForm)).toBe(0);
    undo(config, { env: envOf("alpha") });
    expect(ask(proj)).toBe(2);
    expect(ask(folderForm)).toBe(2);
    expect(ask()).toBe(2);
    expect(ask(join(root, "alpha"))).toBe(2);
    writeFileSync(join(proj, "risa.json"), JSON.stringify({ ...fixture, name: "acme" }));
    expect(ask(proj)).toBe(2);
  });
});

describe("backlog memory retire and notice", () => {
  it("prints the outcome, exits 2 on a refusal; notice prints the line and exits 0", () => {
    const dir = join(root, "acme");
    sh("git", ["init", "-q", "-b", "dev", dir]);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["core.hooksPath", "/dev/null"],
      ["commit.gpgsign", "false"],
    ])
      git(dir, "config", k, v);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const write = (/** @type {Record<string, any>} */ inbox) =>
      writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name: "acme", inbox }, null, 2));
    write({ repo: storeRemote });
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const cli = (/** @type {string[]} */ ...args) => {
      const r = runGroup("node", [BACKLOG, "memory", ...args], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...envOf("alpha"),
          RISA_CONFIG: join(dir, "risa.json"),
          BACKLOG_BY: "",
          BACKLOG_PICKUP: "off",
        },
      });
      return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
    };
    const at = memoryDir(dir, { env: envOf("alpha") });
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "a.md"), "a\n");
    expect(cli("sync", "--quiet").status).toBe(0);
    const note = cli("notice");
    expect(note.status, note.err).toBe(0);
    expect(note.out).toMatch(/1 entry/);
    const before = commits();
    const no = cli("retire");
    expect(no.status).toBe(2);
    expect(no.err).toMatch(/preferences/);
    expect(commits()).toBe(before);
    write({ repo: storeRemote, planning: true });
    const yes = cli("retire");
    expect(yes.status, yes.err).toBe(0);
    expect(marker().files["a.md"]).toBe(sha("a\n"));
    expect(cli("notice")).toMatchObject({ status: 0, out: "" });
    expect(cli("retire", "--undo").status).toBe(0);
    expect(marker().undone).toBeTruthy();
  });
});
