// The backlog's home and the store's many-file write: a temp bare repo stands in for the
// private store, each clone's folder is the test's own (RISA_INBOX_STORE), and the
// configs are temp files, so nothing reads ~/.risa.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir, testTempDir } from "../../loops/test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { ConfigError, loadConfig, planningStore } from "../../loops/config/config.ts";
import { SAMPLE_CONFIG } from "../../loops/sample-project/repo.mjs";
import { HubDown, connect } from "../../loops/store/hub-db.ts";
import { heldHub } from "../../loops/store/hub-worker.ts";
import { freshHub } from "../../loops/test-support/test-hub.ts";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { archiveText, backlogText, backlogTextsOrNoArchive, writeBacklog } from "./homes.ts";
import { hubTexts } from "./hub-home.ts";
import { BRANCH } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { BACKLOG, backlog, hubItems, useQueueFixture } from "../test-backlog-queue-fixture.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const quiet = () => {};

/** @type {string} */ let root;
/** @type {string} */ let remote;
const saved = { ...process.env };

/** A clone's env: its folder the test's own (a machine of its own). */
const envOf = (name = "a") => ({ ...process.env, RISA_INBOX_STORE: join(root, `clones-${name}`) });
const store = (name = "a") => storeFor(remote, { env: envOf(name) });
const onRemote = (...args) => execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
const commits = () => Number(onRemote("rev-list", "--count", BRANCH));
const touched = (sha) =>
  onRemote("diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha).split("\n");

describe("a hub read that didn't get through (RISA-3898)", () => {
  const down = () => new HubDown("the hub call backlog.read took over 10 s");
  /** hubTexts over a hub that fails with ERRORS, one a call, then answers. */
  const read = (/** @type {Error[]} */ ...errors) => {
    let asked = 0;
    const hub = () => {
      asked += 1;
      const e = errors.shift();
      if (e) throw e;
      return null; // the hub answers: it holds no such backlog
    };
    const opts = { env: {}, hub, archived: false };
    const config = loadConfig({ path: SAMPLE_CONFIG }).config;
    try {
      hubTexts(config, opts);
    } catch (e) {
      return { asked, said: /** @type {Error} */ (e).message };
    }
    return { asked, said: "" };
  };

  it("is asked once more, and no further", () => {
    expect(read(down())).toEqual({
      asked: 2,
      said: expect.stringContaining("holds no backlog"),
    });
    expect(read(down(), down(), down())).toEqual({ asked: 2, said: down().message });
  });

  it("isn't asked again for any other failure", () => {
    expect(read(new Error("no such column"))).toEqual({ asked: 1, said: "no such column" });
  });
});

/** The sample config with INBOX as its `inbox` group (undefined: none), loaded from a temp file. */
const configWith = (inbox, name = "cfg") => {
  const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  if (inbox === undefined) delete raw.inbox;
  else raw.inbox = inbox;
  const path = join(root, `${name}.json`);
  writeFileSync(path, JSON.stringify(raw));
  return () => loadConfig({ path }).config;
};
/** The load's problems, or none. */
const problemsOf = (load) => {
  try {
    load();
    return [];
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return e.problems;
  }
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  root = realpathSync(tempDir("backlog-home-"));
  remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
});
afterEach(() => {
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  removeTemp(root);
});

describe("the store's many-file write", () => {
  it("changes two files in one commit touching exactly those two paths", () => {
    const a = store();
    a.write("sample.md", () => "# Inbox\n", "inbox", { log: quiet });
    const seen = [];
    const sha = a.writeFiles(
      ["sample/backlog.md", "sample/backlog-archive.md"],
      (texts) => {
        seen.push(texts);
        return { "sample/backlog.md": "# Backlog\n", "sample/backlog-archive.md": "# Archive\n" };
      },
      "backlog: both",
      { log: quiet },
    );
    expect(seen).toEqual([{ "sample/backlog.md": null, "sample/backlog-archive.md": null }]);
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(touched(sha).sort()).toEqual(["sample/backlog-archive.md", "sample/backlog.md"]);
    expect(onRemote("log", "-1", "--format=%s", sha)).toBe("backlog: both");
    expect(commits()).toBe(2);
    expect(a.read("sample.md")).toBe("# Inbox\n");
  });

  it("rebuilds on the new tip when another clone pushed meanwhile, the edit seeing its text", () => {
    const a = store("a");
    const b = store("b");
    a.writeFiles(
      ["s/backlog.md", "s/backlog-archive.md"],
      () => ({ "s/backlog.md": "base\n", "s/backlog-archive.md": "old\n" }),
      "base",
      { log: quiet },
    );
    /** @type {Record<string, string | null>[]} */
    const seen = [];
    const logged = [];
    const sha = b.writeFiles(
      ["s/backlog.md", "s/backlog-archive.md"],
      (texts) => {
        seen.push(texts);
        if (seen.length === 1) a.write("s/backlog.md", (t) => `${t}from a\n`, "a's line", { log: quiet });
        return {
          "s/backlog.md": `${texts["s/backlog.md"]}from b\n`,
          "s/backlog-archive.md": `${texts["s/backlog-archive.md"]}more\n`,
        };
      },
      "b's lines",
      { log: (l) => logged.push(l) },
    );
    expect(seen.map((t) => t["s/backlog.md"])).toEqual(["base\n", "base\nfrom a\n"]);
    expect(sha).toBe(onRemote("rev-parse", BRANCH));
    expect(a.read("s/backlog.md")).toBe("base\nfrom a\nfrom b\n");
    expect(a.read("s/backlog-archive.md")).toBe("old\nmore\n");
    expect(commits()).toBe(3);
    expect(logged).toEqual(["the inbox store moved; building the edit on its new tip"]);
  });

  it("writes no commit when the edit returns nulls (or the same texts)", () => {
    const a = store();
    a.write("s/backlog.md", () => "x\n", "base", { log: quiet });
    const files = ["s/backlog.md", "s/backlog-archive.md"];
    expect(
      a.writeFiles(files, () => ({ "s/backlog.md": null, "s/backlog-archive.md": null }), "m", {
        log: quiet,
      }),
    ).toBeNull();
    expect(
      a.writeFiles(files, (t) => ({ "s/backlog.md": t["s/backlog.md"], "s/backlog-archive.md": null }), "m", {
        log: quiet,
      }),
    ).toBeNull();
    expect(commits()).toBe(1);
  });

  it("lists the root only: a project's planning folder is never read as an inbox", () => {
    const a = store();
    a.writeFiles(
      ["risa.md", "risa/backlog.md"],
      () => ({ "risa.md": "# Inbox\n", "risa/backlog.md": "# Backlog\n" }),
      "m",
      { log: quiet },
    );
    expect(a.files()).toEqual(["risa.md"]);
  });
});

describe("the setting", () => {
  it("needs inbox.repo", () => {
    const problems = problemsOf(configWith({ planning: true }));
    expect(problems.some((p) => p.endsWith("inbox.planning: needs inbox.repo"))).toBe(true);
  });

  it("gives the planning store's two paths, in the folder named for the store name; null without it", () => {
    expect(planningStore(configWith(undefined)())).toBeNull();
    expect(planningStore(configWith({ repo: remote })())).toBeNull();
    expect(planningStore(configWith({ repo: remote, planning: false })())).toBeNull();
    expect(planningStore(configWith({ repo: remote, planning: true })())).toEqual({
      repo: remote,
      folder: "sample",
      backlog: "sample/backlog.md",
      archive: "sample/backlog-archive.md",
    });
    expect(planningStore(configWith({ repo: remote, file: "other.md", planning: true })())).toEqual({
      repo: remote,
      folder: "other",
      backlog: "other/backlog.md",
      archive: "other/backlog-archive.md",
    });
  });

  it("refuses the store name research (the notes' folder)", () => {
    const problem = "inbox.planning: a project named research can't keep its backlog in the store";
    expect(
      problemsOf(configWith({ repo: remote, file: "research.md", planning: true })).some((p) =>
        p.endsWith(problem),
      ),
    ).toBe(true);
    expect(problemsOf(configWith({ repo: remote, file: "research.md" }))).toEqual([]);
  });
});

describe("the backlog's home", () => {
  it("reads the main checkout's files without the setting, the store's copies with it", () => {
    const main = join(root, "main");
    mkdirSync(join(main, "work"), { recursive: true });
    writeFileSync(join(main, "work/backlog.md"), "trunk backlog\n");
    const env = envOf("a");
    const off = configWith({ repo: remote })();
    expect(backlogText(off, main, { env })).toBe("trunk backlog\n");
    expect(archiveText(off, main, { env })).toBeNull();
    expect(backlogText(configWith(undefined)(), main)).toBe("trunk backlog\n");

    const on = configWith({ repo: remote, planning: true })();
    expect(backlogText(on, main, { env })).toBeNull();
    const sha = writeBacklog(
      on,
      () => ({ backlog: "store backlog\n", archive: "store archive\n" }),
      "backlog: move",
      { env, log: quiet },
    );
    expect(touched(sha).sort()).toEqual(["sample/backlog-archive.md", "sample/backlog.md"]);
    expect(backlogText(on, main, { env: envOf("b") })).toBe("store backlog\n");
    expect(archiveText(on, main, { env: envOf("b") })).toBe("store archive\n");
    expect(backlogText(on, main, { env, fetch: false })).toBe("store backlog\n");
    expect(writeBacklog(on, (t) => ({ backlog: t.backlog }), "m", { env, log: quiet })).toBeNull();
    expect(() => writeBacklog(off, () => ({}), "m", { env })).toThrow(/no inbox\.planning/);
  });

  // RISA-2985: the asks relay reads both in one call; an archive it can't read must not hide
  // the backlog's rows.
  it("an unreadable archive reads as none, said once, the backlog still read", () => {
    const main = join(root, "main");
    mkdirSync(join(main, "work/archive.md"), { recursive: true });
    writeFileSync(join(main, "work/backlog.md"), "trunk backlog\n");
    /** @type {string[]} */
    const said = [];
    const texts = backlogTextsOrNoArchive(configWith(undefined)(), main, { warn: (l) => said.push(l) });
    expect(texts).toEqual({ backlog: "trunk backlog\n", archive: null });
    expect(said).toHaveLength(1);
  });

  // RISA-3044: the fallback is the archive's alone; a hub that fails is asked once, its
  // error raised, the archive not blamed.
  it("a moved project's hub failure throws its own error after one call, nothing said", () => {
    const env = envOf("a");
    store("a").write("sample/backlog-on-hub.json", () => "{}\n", "switch", { log: quiet });
    let calls = 0;
    const hub = () => {
      calls += 1;
      throw new Error("hub fell over");
    };
    /** @type {string[]} */
    const said = [];
    const read = () =>
      backlogTextsOrNoArchive(configWith({ repo: remote, planning: true })(), join(root, "main"), {
        env,
        hub,
        warn: (l) => said.push(l),
      });
    expect(read).toThrow("hub fell over");
    expect(calls).toBe(1);
    expect(said).toEqual([]);
  });
});

// RISA-4475: the read and the write each started a hub-ops Node.
describe("a backlog command's hub calls", () => {
  useQueueFixture("backlog-home-hub-");

  it(
    "a set on a moved project reads and writes the hub with no hub child",
    async () => {
      const dir = testTempDir("backlog-home-nodes-");
      const file = join(dir, "starts");
      const hook = join(dir, "starts.mjs");
      writeFileSync(
        hook,
        `import { appendFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
if (isMainThread) appendFileSync(${JSON.stringify(file)}, process.argv[1] + "\\n");
`,
      );
      const r = await backlog(["set", "B-2", "status=dropped"], {
        env: { NODE_OPTIONS: `--import ${hook}` },
      });
      expect(r, r.err).toMatchObject({ status: 0 });
      expect(hubItems().find((x) => x.id === "B-2").status).toBe("dropped");
      expect(readFileSync(file, "utf8").trim().split("\n")).toEqual([BACKLOG]);
    },
    scaledWait(60_000),
  );

  const SERVER = process.env.RISA_TEST_PG_URL ?? "";
  it.skipIf(!SERVER)(
    "its calls share one connection, closed by drop",
    async () => {
      const { url, drop } = await freshHub(testTempDir("backlog-home-held-"), SERVER);
      onTestFinished(drop);
      const admin = await connect(SERVER);
      onTestFinished(() => admin.end());
      const pids = async () =>
        (
          await admin.query("select pid from pg_stat_activity where datname = $1", [
            new URL(url).pathname.slice(1),
          ])
        ).map((r) => r.pid);
      const held = heldHub();
      const read = () => held.call("claims.export", null, { env: { ...process.env, RISA_HUB_URL: url } });
      read();
      const first = await pids();
      expect(first).toHaveLength(1);
      read();
      expect(await pids()).toEqual(first);
      held.drop();
      await expect.poll(pids, { timeout: scaledWait(5_000) }).toEqual([]);
    },
    scaledWait(60_000),
  );
});
