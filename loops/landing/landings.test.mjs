// `risa landings`: the CLI against a temp bare remote standing in for the private store;
// the clones (RISA_INBOX_STORE), the machine config and the projects' configs are the
// test's own, never ~/.risa or this checkout's config.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { storeFor, storeProjectList } from "../../backlog/inbox-store-write.ts";
import { storeTopics } from "../../backlog/plan-home.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./landings.ts", import.meta.url).pathname;
const RISA = new URL("../../bin/risa", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const saved = { ...process.env };

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {Record<string, string>} */ let projects;
/** @type {string} */ let elsewhere;
/** @type {Record<string, string | undefined>} */ let env;

/** git ARGS (in a process group, test-temp.mjs); throws on a non-zero exit. */
const git = (...a) => {
  const r = runGroup("git", a, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const onStore = (...a) => git("-C", remote, ...a);
const commits = () => {
  try {
    return Number(onStore("rev-list", "--count", "main"));
  } catch {
    return 0;
  }
};

/** The CLI from CWD (sample-app's checkout by default). */
const cli = (args, { cwd = projects["sample-app"], bin = false } = {}) => {
  const r = bin
    ? runGroup(RISA, ["landings", ...args], { cwd, encoding: "utf8", env })
    : runGroup("node", [CLI, ...args], { cwd, encoding: "utf8", env });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
};

/** A checkout for project NAME whose config has INBOX as its `inbox` group. */
const project = (name, inbox) => {
  const dir = join(root, name);
  git("init", "-q", "-b", "main", dir);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name, inbox }, null, 2));
  return dir;
};

const body = (tag) => {
  const f = join(root, `${tag}.md`);
  writeFileSync(f, `# Landed: ${tag}\n\n- What to try\n`);
  return f;
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(testTempDir("landings-"));
  remote = join(root, "store.git");
  git("init", "-q", "--bare", "-b", "main", remote);
  elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere);
  projects = {
    "sample-app": project("sample-app", { repo: remote, planning: true }),
    "other-app": project("other-app", { repo: remote, planning: true }),
    "plain-app": project("plain-app", { repo: remote }),
  };
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({ repos: Object.values(projects).map((path) => ({ path, work: true })) }),
  );
  const { RISA_CONFIG: _, RISA_CONFIG_FOUND: __, ...rest } = process.env;
  env = { ...rest, RISA_INBOX_STORE: join(root, "clones"), RISA_MACHINE_CONFIG: machine };
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

describe("write and append", () => {
  it("writes one commit under the stem, a free suffix for other text, nothing for the same text", () => {
    const stem = "2026-12-01-0930-topic-x";
    let r = cli(["write", "--name", stem, "--from", body("a")]);
    expect([r.status, r.out]).toEqual([0, `${stem}\n`]);
    expect(commits()).toBe(1);
    expect(onStore("show", `main:to-test-sample-app/${stem}.md`)).toBe("# Landed: a\n\n- What to try");

    r = cli(["write", "--name", stem, "--from", body("b")]);
    expect([r.status, r.out]).toEqual([0, `${stem}-2\n`]);
    expect(commits()).toBe(2);

    r = cli(["write", "--name", stem, "--from", body("a")]);
    expect([r.status, r.out]).toEqual([0, `${stem}\n`]);
    r = cli(["write", "--name", stem, "--from", body("b")]);
    expect([r.status, r.out]).toEqual([0, `${stem}-2\n`]);
    expect(commits()).toBe(2);

    r = cli(["append", `${stem}-2`, "--text", "- The flakes weren't all filed. Retry: `x`"]);
    expect(r.status).toBe(0);
    expect(commits()).toBe(3);
    expect(cli(["show", `${stem}-2`]).out).toBe(
      "# Landed: b\n\n- What to try\n- The flakes weren't all filed. Retry: `x`\n",
    );
  });
});

describe("list and show", () => {
  beforeEach(() => {
    cli(["write", "--name", "2026-11-30-1700-old-topic", "--from", body("old")]);
    cli(["write", "--name", "2026-12-01-0930-topic-x", "--from", body("new")]);
    cli(["write", "--name", "2026-12-01-0815-elsewhere", "--from", body("o")], {
      cwd: projects["other-app"],
    });
  });

  it("lists newest first, limits, and gives the JSON shapes", () => {
    expect(cli(["list"]).out).toBe("2026-12-01-0930-topic-x\n2026-11-30-1700-old-topic\n");
    expect(cli(["list", "--limit", "1"]).out).toBe("2026-12-01-0930-topic-x\n");
    expect(JSON.parse(cli(["list", "--json"]).out)).toEqual([
      { name: "2026-12-01-0930-topic-x", date: "2026-12-01 09:30", topic: "topic-x" },
      { name: "2026-11-30-1700-old-topic", date: "2026-11-30 17:00", topic: "old-topic" },
    ]);
    expect(JSON.parse(cli(["show", "2026-12-01-0930-topic-x", "--json"]).out)).toEqual({
      name: "2026-12-01-0930-topic-x",
      project: "sample-app",
      text: "# Landed: new\n\n- What to try\n",
    });
  });

  it("reads another project's folder with --project, from outside any project too", () => {
    expect(cli(["list", "--project", "other-app"]).out).toBe("2026-12-01-0815-elsewhere\n");
    const r = cli(["list", "--project", "other-app"], { cwd: elsewhere, bin: true });
    expect([r.status, r.out]).toEqual([0, "2026-12-01-0815-elsewhere\n"]);
    expect(cli(["show", "2026-12-01-0815-elsewhere", "--project", "other-app"]).out).toBe(
      "# Landed: o\n\n- What to try\n",
    );
  });

  it("exits 1 naming a missing report", () => {
    const r = cli(["show", "2026-01-01-0000-nope"]);
    expect([r.status, r.err]).toEqual([1, expect.stringContaining("2026-01-01-0000-nope")]);
  });

  it("leaves the store's project list and plan topics as they were", () => {
    const config = loadConfig({ path: join(projects["sample-app"], "risa.json"), env }).config;
    const store = storeFor(remote, { env });
    store.write("sample-app.md", () => "# inbox\n", "inbox", { log: () => {} });
    store.write("sample-app/topic-x-plan.md", () => "# plan\n", "plan", { log: () => {} });
    const before = { projects: storeProjectList(remote, { env }), topics: storeTopics(config, { env }) };
    cli(["write", "--name", "2026-12-02-1000-more", "--from", body("more")]);
    expect({ projects: storeProjectList(remote, { env }), topics: storeTopics(config, { env }) }).toEqual(
      before,
    );
    expect(before.topics).toEqual(["topic-x"]);
    const files = onStore("ls-tree", "-r", "--name-only", "main").split("\n");
    expect(files).toContain("to-test-sample-app/2026-12-02-1000-more.md");
    expect(files.every((f) => f.split("/").length <= 2)).toBe(true);
  });
});

describe("--no-fetch", () => {
  it("reads a store-only project's file list from the last fetched copy (RISA-1854)", () => {
    storeFor(remote, { env }).write("ghost-app.md", () => "# inbox\n", "inbox", { log: () => {} });
    expect(cli(["list", "--project", "ghost-app"]).out).toBe("no landing reports\n");
    const away = { ...env, RISA_INBOX_STORE: join(root, "other-clones") };
    storeFor(remote, { env: away }).write(
      "to-test-ghost-app/2026-12-01-0930-topic-x.md",
      () => "# Landed: g\n",
      "landing",
      { log: () => {} },
    );
    expect(cli(["list", "--project", "ghost-app", "--no-fetch"]).out).toBe("no landing reports\n");
    expect(cli(["list", "--project", "ghost-app"]).out).toBe("2026-12-01-0930-topic-x\n");
  });
});

describe("no store home", () => {
  it("list exits 1 and write exits 3, writing nothing", () => {
    const cwd = projects["plain-app"];
    let r = cli(["list"], { cwd });
    expect([r.status, r.err]).toEqual([1, expect.stringContaining("no inbox.planning")]);
    r = cli(["write", "--name", "2026-12-01-0930-topic-x", "--from", body("a")], { cwd });
    expect(r.status).toBe(3);
    expect(commits()).toBe(0);
  });
});
