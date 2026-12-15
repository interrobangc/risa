// The brief home (loops/store/brief-home.test.mjs): a temp bare repo stands in for the
// private store, each clone's folder is the test's own (RISA_INBOX_STORE), the configs are
// temp files (RISA_CONFIG for the CLI), so nothing reads ~/.risa.
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANCH, StoreError } from "../../backlog/inbox-store-read.ts";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import { MAX_AGE_MS, briefKey, dropBrief, getBrief, putBrief } from "./brief-home.ts";
import { loadConfig } from "../config/config.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./brief-home.ts", import.meta.url));
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const quiet = () => {};

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {Record<string, string | undefined>} */ let envA;
/** @type {Record<string, string | undefined>} */ let envB;
const saved = { ...process.env };

/** Git in the store's bare repo, through a process group of its own; a failure throws. */
const onRemote = (...args) => {
  const r = runGroup("git", ["-C", remote, ...args], { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr ?? "").trim()}`);
  return String(r.stdout ?? "").trim();
};
const commits = () => {
  try {
    return Number(onRemote("rev-list", "--count", BRANCH));
  } catch {
    return 0;
  }
};

/** The sample config with INBOX as its `inbox` group (null or undefined: none), from a temp file. */
const configWith = (inbox) => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  if (inbox == null) delete raw.inbox;
  else raw.inbox = inbox;
  const path = join(root, "cfg.json");
  writeFileSync(path, JSON.stringify(raw));
  return { config: loadConfig({ path }).config, path };
};
const stored = () => configWith({ repo: remote }).config;

/** Runs the CLI with CONFIG's file and ENV's clones. */
const cli = (args, { env = envA, inbox = /** @type {any} */ ({ repo: remote }), limit = 30 } = {}) => {
  const { path } = configWith(inbox);
  const r = runGroup(process.execPath, [CLI, ...args], {
    cwd: root,
    env: { ...env, RISA_CONFIG: path },
    encoding: "utf8",
    limit,
  });
  return { code: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("brief-home-"));
  remote = join(root, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", remote], { limit: 30 }).status).toBe(0);
  const base = { ...process.env, RISA_MACHINE_NAME: "m1", RISA_INBOX_STORE_BACKOFF_MS: "1" };
  delete base.RISA_BRIEF_HOME_STALL;
  envA = { ...base, RISA_INBOX_STORE: join(root, "clones-a") };
  envB = { ...base, RISA_INBOX_STORE: join(root, "clones-b") };
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  removeTemp(root);
});

describe("with no inbox group", () => {
  it("has no key, reads none, drops nothing, and the CLI exits 2", () => {
    const { config } = configWith(undefined);
    expect(briefKey(config, "backlog")).toBeNull();
    expect(getBrief(config, "backlog", { env: envA })).toBeNull();
    expect(dropBrief(config, "backlog", { env: envA })).toBeNull();
    expect(() => putBrief(config, "backlog", "x\n", { env: envA })).toThrow(/no inbox store/);
    const r = cli(["drop", "backlog"], { inbox: null });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/no inbox store/);
  });
});

describe("with an inbox store", () => {
  it("is the inbox file's folder's brief-<session>.md", () => {
    expect(briefKey(stored(), "slice-topic-2")).toBe("sample/brief-slice-topic-2.md");
    expect(() => briefKey(stored(), "../x")).toThrow(/not a session name/);
  });

  it("puts a stamped brief another clone reads without its stamp", () => {
    const now = Date.now();
    const sha = putBrief(stored(), "backlog", "# Brief\n\nCarry on.\n", { env: envA, now, log: quiet });
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    const raw = /** @type {string} */ (storeFor(remote, { env: envB }).read("sample/brief-backlog.md"));
    expect(raw.split("\n")[0]).toBe(
      `<!-- brief session=backlog machine=m1 at=${new Date(now).toISOString()} -->`,
    );
    const brief = getBrief(stored(), "backlog", { env: envB, now: now + 5000 });
    expect(brief).toEqual({
      text: "# Brief\n\nCarry on.\n",
      age: 5000,
      machine: "m1",
      at: new Date(now).toISOString(),
    });
  });

  it("drops in one commit, leaving an empty file that reads as none", () => {
    putBrief(stored(), "backlog", "brief\n", { env: envA, log: quiet });
    const before = commits();
    expect(dropBrief(stored(), "backlog", { env: envA, log: quiet })).toBe(onRemote("rev-parse", BRANCH));
    expect(commits()).toBe(before + 1);
    expect(onRemote("show", `${BRANCH}:sample/brief-backlog.md`)).toBe("");
    expect(getBrief(stored(), "backlog", { env: envB })).toBeNull();
    // Dropping the empty file again is no commit.
    expect(dropBrief(stored(), "backlog", { env: envB, log: quiet })).toBeNull();
    expect(commits()).toBe(before + 1);
  });

  it("makes no commit dropping a brief that was never put", () => {
    storeFor(remote, { env: envA }).write("sample.md", () => "# Inbox\n", "inbox", { log: quiet });
    expect(dropBrief(stored(), "backlog", { env: envA, log: quiet })).toBeNull();
    expect(commits()).toBe(1);
  });

  it("reads a brief over 24 hours old as none and drops it", () => {
    const now = Date.now();
    putBrief(stored(), "slice-t-1", "old\n", { env: envA, now: now - MAX_AGE_MS - 60_000, log: quiet });
    const before = commits();
    expect(getBrief(stored(), "slice-t-1", { env: envB, now, log: quiet })).toBeNull();
    expect(commits()).toBe(before + 1);
    expect(onRemote("show", `${BRANCH}:sample/brief-slice-t-1.md`)).toBe("");
  });

  it("reads the last fetched copy with fetch: false, and when the store is gone", () => {
    putBrief(stored(), "backlog", "kept\n", { env: envA, log: quiet });
    expect(getBrief(stored(), "backlog", { env: envB })?.text).toBe("kept\n");
    putBrief(stored(), "backlog", "newer\n", { env: envA, log: quiet });
    expect(getBrief(stored(), "backlog", { env: envB, fetch: false })?.text).toBe("kept\n");
    rmSync(remote, { recursive: true, force: true });
    expect(getBrief(stored(), "backlog", { env: envB })?.text).toBe("kept\n");
  });

  it("throws a StoreError for a store it can't fetch with no fetched copy, and the CLI exits 1", () => {
    const gone = join(root, "gone.git");
    const { config } = configWith({ repo: gone });
    expect(() => getBrief(config, "backlog", { env: envA })).toThrow(StoreError);
    expect(getBrief(config, "backlog", { env: envA, fetch: false })).toBeNull();
    const r = cli(["get", "backlog", "--out", join(root, "out.md")], { inbox: { repo: gone } });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/brief-home: .*gone\.git/);
  });
});

describe("the CLI", () => {
  it("puts, gets to --out (exit 0), drops, then gets none (exit 3)", () => {
    const file = join(root, "brief.md");
    const out = join(root, "out.md");
    writeFileSync(file, "# Brief\n");
    expect(cli(["put", "backlog", "--file", file]).code).toBe(0);
    const got = cli(["get", "backlog", "--out", out], { env: envB });
    expect(got.code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("# Brief\n");
    expect(got.stdout).toMatch(/^machine=m1 at=\S+ age=\d+\n$/);
    expect(cli(["drop", "backlog"]).code).toBe(0);
    rmSync(out);
    expect(cli(["get", "backlog", "--out", out], { env: envB }).code).toBe(3);
    expect(existsSync(out)).toBe(false);
  });

  it("refuses a bad call with exit 1", () => {
    expect(cli(["put", "backlog"]).code).toBe(1);
    expect(cli(["get", "backlog", "--out", "x", "--timeout", "soon"]).code).toBe(1);
    expect(cli(["fly", "backlog"]).code).toBe(1);
  });

  it("stops work that outlasts --timeout, exiting 1 and leaving none of its group", async () => {
    const r = cli(["drop", "backlog", "--timeout", "1"], { env: { ...envA, RISA_BRIEF_HOME_STALL: "1" } });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/took over 1s; stopped it/);
    const pgid = Number(/process group (\d+)/.exec(r.stderr)?.[1]);
    expect(pgid).toBeGreaterThan(0);
    // The group's last members are reaped a moment after the kill.
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try {
        process.kill(-pgid, 0);
        await new Promise((done) => setTimeout(done, 20));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });
});
