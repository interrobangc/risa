// The inbox keeper (inbox-keeper.ts) and the inbox session's lease (fleet-reconciler, RISA-1333): the front
// door's inbox hop to the machine's keeper, run as children against temp checkouts; and the tick in this
// process on the dispatch fixture, the lead fixed (test-lead.ts leadDoor): the inbox session is kept by the
// keeper's dispatcher on the machine that holds the `inbox` lease, the backlog session by the project's lead.
// All projects, machines and sessions are fictional; never this checkout's config or ~/.risa.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  env as fixtureEnv,
  main as fixtureMain,
  scripts,
  setRows,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { ledBy, leadDoor, leadsHere } from "../test-support/test-lead.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = new URL(".", import.meta.url).pathname;
const ME = "mac-a";
/** Node's own loader, as the fixture's ok(): Vitest's would transform the copy's six hundred modules first. */
const load = createRequire(import.meta.url);

describe("the front door's inbox hop to the inbox keeper", () => {
  const compileCache = useCompileCache();
  /** @type {string} */ let root;
  /** @type {Record<string, string>} */ const repos = {};
  /** @type {Record<string, string | undefined>} */ let base;

  /** A project's main checkout at root/NAME: the fixture's risa.json, renamed, its inbox the temp store. */
  const project = (/** @type {string} */ name) => {
    const dir = join(root, name);
    const git = (/** @type {string[]} */ ...a) => {
      const r = runGroup("git", ["-C", dir, ...a], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    };
    runGroup("git", ["init", "-q", "-b", "dev", dir]);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...fixture, name, inbox: { repo: join(root, "store.git") } }, null, 2),
    );
    writeFileSync(join(dir, ".gitignore"), ".loops/\n");
    git("add", ".");
    git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    return dir;
  };

  beforeAll(() => {
    root = realpathSync(tempDir("inbox-keeper-"));
    runGroup("git", ["init", "-q", "--bare", join(root, "store.git")]);
    // The machine config: an idle repo first (work off), then the inbox keeper, then a second repo with inbox.
    for (const name of ["idle", "first", "second"]) repos[name] = project(name);
    const machineFile = join(root, "machine.json");
    writeFileSync(
      machineFile,
      JSON.stringify({
        repos: [
          { path: repos.idle, work: false },
          { path: repos.first, work: true },
          { path: repos.second, work: true },
        ],
      }),
    );
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude-stub"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    mkdirSync(join(root, "iTerm.app"));
    const inboxDir = join(root, "home/.risa/inbox");
    mkdirSync(inboxDir, { recursive: true });
    writeFileSync(
      join(root, "claude.json"),
      JSON.stringify({ projects: { [inboxDir]: { hasTrustDialogAccepted: true } } }),
    );
    writeFileSync(join(root, "processes"), "");
    base = childEnv({
      ...compileCache(root),
      PATH: `${bin}:${process.env.PATH}`,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: ME,
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_CAPTAIN: "Nechayev",
      RISA_CLAUDE_BIN: join(bin, "claude-stub"),
      RISA_ITERM_APP: join(root, "iTerm.app"),
      RISA_PROCESS_FILE: join(root, "processes"),
      RISA_USAGE_WATCH: "off",
      RISA_INBOX_DIR: inboxDir,
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_CLAUDE_CONFIG: join(root, "claude.json"),
    });
  });
  afterAll(() => removeTemp(root));

  it("names the first work-on repo with inbox, skipping one switched off", () => {
    const r = runGroup("node", [join(HERE, "inbox-keeper.ts"), "inbox-repo"], {
      encoding: "utf8",
      env: base,
    });
    expect(r.stdout.trim()).toBe(repos.first);
  });

  it("moves an inherited RISA_SESSIONS_DIR to the keeper's, so the record lands there (RISA-1072)", () => {
    const own = join(repos.second, ".loops/.sessions");
    const r = runGroup(process.execPath, [join(HERE, "../commands/cli.ts"), "inbox"], {
      cwd: repos.second,
      encoding: "utf8",
      env: { ...base, RISA_SESSIONS_DIR: own },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(existsSync(join(repos.first, ".loops/.sessions/inbox.json"))).toBe(true);
    expect(existsSync(join(own, "inbox.json"))).toBe(false);
  });
});

describe("the inbox session is kept where the inbox lease is held", () => {
  useDispatchRepo();

  const PROJECT = "fixture";
  const root = realpathSync(tempDir("inbox-lease-"));
  /** @type {NodeJS.ProcessEnv} */ let saved;
  /** @type {string} */ let cwd;
  beforeAll(() => {
    const inboxDir = join(root, "inbox");
    mkdirSync(inboxDir, { recursive: true });
    // The inbox folder trusted, as a first `risa inbox` by hand leaves it; no session live.
    writeFileSync(
      join(root, "claude.json"),
      JSON.stringify({ projects: { [inboxDir]: { hasTrustDialogAccepted: true } } }),
    );
    writeFileSync(join(root, "processes"), "");
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv);
    cwd = process.cwd();
    process.chdir(fixtureMain);
    setRows([]);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  /**
   * A dry run's keep-alive lines by kind, with the lead as ANSWERS say (a name left out: no lease in use)
   * and KEEPER the machine's inbox keeper (default: this repo).
   */
  const keepAlive = async (
    /** @type {Record<string, import("./door.ts").LeadAnswer>} */ answers,
    keeper = fixtureMain,
  ) => {
    const home = /** @type {any} */ (
      leadDoor(
        {
          ...door,
          // A target with no store read: the lead is the door's, and the claims step finds none to read.
          targetOf: () => ({ store: { read: () => null, names: () => [] }, project: PROJECT }),
          inboxKeeper: () => ({ main: keeper }),
        },
        answers,
        ME,
      )
    );
    const { pathsOf, tick } = load(scripts("dispatch.mjs"));
    const env = {
      ...fixtureEnv,
      HOME: join(root, "home"),
      RISA_MACHINE_NAME: ME,
      RISA_MACHINE_CONFIG: "",
      RISA_KEEP_SESSIONS: "on",
      RISA_INBOX_DIR: join(root, "inbox"),
      RISA_CLAUDE_CONFIG: join(root, "claude.json"),
      RISA_PROCESS_FILE: join(root, "processes"),
    };
    const r = tick(pathsOf(fixtureMain, env), { env, say: () => {}, home, fleet: null, dryRun: true });
    const line = (/** @type {string} */ kind) =>
      r.lines.find((/** @type {string} */ l) => l.startsWith(`keep-alive ${kind}:`)) ?? "";
    return { inbox: line("inbox"), backlog: line("backlog") };
  };

  it("project led elsewhere, inbox lease here: the inbox session is kept here, the backlog session isn't", async () => {
    const k = await keepAlive({ [PROJECT]: ledBy("mac-b"), inbox: leadsHere });
    expect(k.inbox).toContain("open");
    expect(k.inbox).not.toContain("leads");
    expect(k.backlog).toContain(`mac-b leads ${PROJECT}`);
  });

  it("project led here, inbox lease elsewhere: the backlog session is kept here, the inbox session isn't", async () => {
    const k = await keepAlive({ [PROJECT]: leadsHere, inbox: ledBy("mac-b") });
    expect(k.inbox).toContain("mac-b leads inbox");
    expect(k.backlog).toContain("open");
    expect(k.backlog).not.toContain("leads");
  });

  it("a repo that isn't the machine's keeper leaves the inbox session to the keeper, whoever holds the lease", async () => {
    const k = await keepAlive({ [PROJECT]: leadsHere, inbox: leadsHere }, join(root, "elsewhere"));
    expect(k.inbox).toContain(`the inbox keeper is ${join(root, "elsewhere")}`);
    expect(k.backlog).toContain("open");
  });

  it("with no lease in use, the keeper keeps both", async () => {
    const k = await keepAlive({});
    expect(k.inbox).toContain("open");
    expect(k.backlog).toContain("open");
  });
});
