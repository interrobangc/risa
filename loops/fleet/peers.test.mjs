// A backlog session's peers (peers.ts, RISA-984): the machine config's other
// repos by their own configs' names, the inbox store's projects with their leads, its
// CLI's lines, and the backlog prompt's peer rule rendered from them. Temp repos, a
// temp machine config, a temp bare repo as the store and a hub of the test's own for the leases; never ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { leadScene } from "../test-support/test-lead.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { peersOf } from "./peers.ts";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const PEERS = fileURLToPath(new URL("./peers.ts", import.meta.url));
const root = realpathSync(tempDir("peers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
/** A folder at ROOT/DIR holding a risa.json named NAME (TEXT: the file's text instead). */
const repo = (/** @type {string} */ dir, /** @type {string} */ name, text = "") => {
  const path = join(root, dir);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "risa.json"), text || JSON.stringify({ ...sample, name }));
  return path;
};
/** makeRepo copies loops/ alone; peers.ts reads the store through backlog/ beside it. */
const withBacklog = (/** @type {string} */ path) =>
  cpSync(fileURLToPath(new URL("../../backlog", import.meta.url)), join(path, "backlog"), {
    recursive: true,
    filter: (src) => !src.endsWith(".test.mjs"),
  });
const main = join(root, "main");
makeRepo(main);
withBacklog(main);
const alpha = repo("alpha", "alpha-app");
const beta = repo("beta", "beta-site");
const broken = repo("broken", "", "{ not json");

/** A machine config listing REPOS (paths), as RISA_MACHINE_CONFIG (and an empty store root). */
const machine = (/** @type {string} */ file, /** @type {string[]} */ repos) => {
  const path = join(root, file);
  writeFileSync(path, JSON.stringify({ repos: repos.map((p) => ({ path: p })) }));
  return { RISA_MACHINE_CONFIG: path, RISA_INBOX_STORE: join(root, "no-clones") };
};

/** peersOf FROM (main) on ENV, with the warnings it gave. */
const peers = (/** @type {Record<string, string>} */ env, from = main) => {
  /** @type {string[]} */
  const warnings = [];
  return { peers: peersOf(from, env, (l) => void warnings.push(l)), warnings };
};
/** A peer here with no store and no lead. */
const local = (/** @type {string} */ name, /** @type {string} */ path) => ({
  name,
  main: path,
  backlog: sample.tool.backlog,
  lead: null,
  store: false,
});

// The store: a temp bare repo holding inbox files for the first repo (sample.md) and
// for sample-peer and gamma (gamma.md: the inbox stem of the gamma-app repo here), its claims
// on the hub; the hub's leases name another machine for sample-peer and this one for gamma.
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
const storeEnv = {
  ...process.env,
  HOME: join(root, "home"),
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
  RISA_INBOX_STORE: join(root, "clones"),
};
const store = storeFor(remote, { env: storeEnv });
for (const [file, text] of [
  ["sample.md", "# sample\n"],
  ["sample-peer.md", "# sample-peer\n"],
  ["gamma.md", "# gamma\n"],
  [MARKER_FILE, markerText(["claims"])],
])
  store.write(file, () => text, `seed ${file}`, { log: () => {} });
store.files(); // the clone holds the last fetched copy, which peersOf reads
const inboxed = { ...sample, inbox: { repo: remote } };
const first = join(root, "first");
const firstConfig = join(root, "first.json");
writeFileSync(firstConfig, JSON.stringify(inboxed));
makeRepo(first, { config: firstConfig });
withBacklog(first);
const gamma = repo(
  "gamma",
  "gamma-app",
  JSON.stringify({ ...sample, name: "gamma-app", inbox: { repo: remote, file: "gamma.md" } }),
);
/** A machine config listing REPOS, on the seeded store's clones. */
const stored = (/** @type {string} */ file, /** @type {string[]} */ repos) => ({
  ...machine(file, repos),
  RISA_INBOX_STORE: storeEnv.RISA_INBOX_STORE,
  RISA_HUB_URL: hubUrl,
  HOME: storeEnv.HOME,
});
let hubUrl = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub")));
  for (const [project, machine] of [
    ["sample-peer", "mac-b"],
    ["gamma", "mac-a"],
    ["sample", "mac-a"],
    ["inbox", "mac-a"],
  ])
    await leadScene(hubUrl, { project, machine });
}, scaledWait(120_000));
afterAll(() => dropHub());

describe("peersOf", () => {
  it("answers in a process that loaded no budget, ledger or answers module", () => {
    const file = join(import.meta.dirname, "peers.ts");
    const code = `const { registerHooks } = require("node:module");
      const seen = [];
      registerHooks({ load: (url, context, next) => (seen.push(url), next(url, context)) });
      const { peersOf } = require(${JSON.stringify(file)});
      const peers = peersOf(${JSON.stringify(first)}, process.env).map((p) => p.name);
      console.log(JSON.stringify({ peers, seen }));`;
    const env = { ...process.env, ...stored("process.json", [first, alpha]) };
    const r = runGroup(process.execPath, ["-e", code], { env, encoding: "utf8", limit: 30 });
    const { peers: names, seen } = JSON.parse(String(r.stdout));
    expect(names).toContain("sample-peer");
    expect(seen.some((/** @type {string} */ u) => u.endsWith("/fleet/peers.ts"))).toBe(true);
    expect(seen.filter((/** @type {string} */ u) => /fleet-(?:budget|records|asks|claims)/.test(u))).toEqual(
      [],
    );
  });

  it("has none without a machine config", () => {
    expect(peers({ RISA_MACHINE_CONFIG: "" })).toEqual({ peers: [], warnings: [] });
    expect(peers({ RISA_MACHINE_CONFIG: join(root, "missing.json") })).toEqual({ peers: [], warnings: [] });
  });

  it("has none when the machine config lists only this repo", () => {
    expect(peers(machine("only.json", [main]))).toEqual({ peers: [], warnings: [] });
  });

  it("names each other repo by its own config's name", () => {
    expect(peers(machine("two.json", [alpha, main, beta]))).toEqual({
      peers: [local("alpha-app", alpha), local("beta-site", beta)],
      warnings: [],
    });
  });

  it("leaves out a repo whose config won't load, with a warning", () => {
    const { peers: got, warnings } = peers(machine("broken.json", [main, broken, alpha]));
    expect(got.map((p) => p.name)).toEqual(["alpha-app"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(new RegExp(`^peers: ${broken} left out: its project config doesn't load`));
  });

  it("has none, with a warning, when the machine config won't load", () => {
    const path = join(root, "bad-machine.json");
    writeFileSync(path, JSON.stringify({ repos: "no" }));
    const { peers: got, warnings } = peers({ RISA_MACHINE_CONFIG: path });
    expect(got).toEqual([]);
    expect(warnings[0]).toMatch(/^peers: the machine config doesn't load/);
  });

  it("adds the store's projects with their leads and no main; a repo here by its inbox stem, once", () => {
    const { peers: got, warnings } = peers(stored("store.json", [first, alpha, gamma]), first);
    expect(warnings).toEqual([]);
    expect(got).toEqual([
      local("alpha-app", alpha),
      { name: "gamma", main: gamma, backlog: sample.tool.backlog, lead: "mac-a", store: true },
      { name: "sample-peer", main: null, backlog: null, lead: "mac-b", store: true },
    ]);
  });

  it("with no store, lists just the machine config's repos", () => {
    const env = machine("nostore.json", [alpha, main, beta]);
    expect(peers({ ...env, RISA_INBOX_STORE: storeEnv.RISA_INBOX_STORE })).toEqual({
      peers: [local("alpha-app", alpha), local("beta-site", beta)],
      warnings: [],
    });
  });

  it("leases that can't be read leave every lead null, with one warning", () => {
    const { peers: got, warnings } = peers(
      {
        ...stored("no-hub.json", [first, alpha]),
        RISA_HUB_URL: "postgres://127.0.0.1:1/nowhere",
        HOME: join(root, "no-hub-home"),
      },
      first,
    );
    expect(got).toEqual([
      local("alpha-app", alpha),
      { name: "gamma", main: null, backlog: null, lead: null, store: true },
      { name: "sample-peer", main: null, backlog: null, lead: null, store: true },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^peers: the leases can't be read/);
  });
});

describe("peersOf, a project with the folder-form config (RISA-1106)", () => {
  /** A folder at ROOT/DIR holding only .risa/config.json, of CONFIG. */
  const folderRepo = (/** @type {string} */ dir, /** @type {Record<string, any>} */ config) => {
    const path = join(root, dir);
    mkdirSync(join(path, ".risa"), { recursive: true });
    writeFileSync(join(path, ".risa", "config.json"), JSON.stringify(config));
    return path;
  };
  // Another store, listed first in the machine config: the store chosen when the
  // asking project's own config isn't read.
  const otherRemote = join(root, "other-store.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", otherRemote]);
  const otherStore = storeFor(otherRemote, { env: storeEnv });
  otherStore.write("other-only.md", () => "# other-only\n", "seed", { log: () => {} });
  otherStore.files();
  const other = repo(
    "other",
    "",
    JSON.stringify({ ...sample, name: "other-app", inbox: { repo: otherRemote } }),
  );
  const folderFirst = folderRepo("folder-first", inboxed);
  const folderGamma = folderRepo("folder-gamma", {
    ...sample,
    name: "gamma-app",
    inbox: { repo: remote, file: "gamma.md" },
  });
  const folderAlpha = folderRepo("folder-alpha", { ...sample, name: "alpha-folder" });

  it("as the asking project, reads its own store and never lists itself", () => {
    const { peers: got, warnings } = peers(
      stored("folder-asks.json", [other, folderFirst, alpha]),
      folderFirst,
    );
    expect(warnings).toEqual([]);
    expect(got).toEqual([
      { name: "other-app", main: other, backlog: sample.tool.backlog, lead: null, store: true },
      local("alpha-app", alpha),
      { name: "gamma", main: null, backlog: null, lead: "mac-a", store: true },
      { name: "sample-peer", main: null, backlog: null, lead: "mac-b", store: true },
    ]);
  });

  it("as a machine-config repo, is a peer by its store name, with its checkout and backlog, no warning", () => {
    const { peers: got, warnings } = peers(
      stored("folder-repos.json", [first, folderAlpha, folderGamma]),
      first,
    );
    expect(warnings).toEqual([]);
    expect(got).toEqual([
      local("alpha-folder", folderAlpha),
      { name: "gamma", main: folderGamma, backlog: sample.tool.backlog, lead: "mac-a", store: true },
      { name: "sample-peer", main: null, backlog: null, lead: "mac-b", store: true },
    ]);
  });

  it("leaves out a repo with no config, with one warning", () => {
    const bare = join(root, "no-config");
    mkdirSync(bare, { recursive: true });
    const { peers: got, warnings } = peers(machine("no-config.json", [main, bare, alpha]));
    expect(got).toEqual([local("alpha-app", alpha)]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(new RegExp(`^peers: ${bare} left out: its project config doesn't load`));
  });
});

describe("node peers.ts --main", () => {
  const cli = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env) =>
    spawnSync("node", [PEERS, ...args], {
      encoding: "utf8",
      env: childEnv({ PATH: process.env.PATH, HOME: process.env.HOME, ...env }),
    });

  it("prints one line per peer, and the warnings on stderr", () => {
    const r = cli(["--main", main], machine("cli.json", [main, alpha, broken, beta]));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      `alpha-app\t${alpha}\t${sample.tool.backlog}\t-\t-\nbeta-site\t${beta}\t${sample.tool.backlog}\t-\t-\n`,
    );
    expect(r.stderr).toContain(`peers: ${broken} left out`);
  });

  it("prints a store-only peer with dashes for its main and backlog, and its lead", () => {
    const r = cli(["--main", first], stored("cli-store.json", [first, gamma]));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(
      `gamma\t${gamma}\t${sample.tool.backlog}\tmac-a\tstore\nsample-peer\t-\t-\tmac-b\tstore\n`,
    );
  });

  it("prints nothing without a machine config, and refuses a bad usage", () => {
    expect(cli(["--main", main], { RISA_MACHINE_CONFIG: "" })).toMatchObject({ status: 0, stdout: "" });
    expect(cli([], { RISA_MACHINE_CONFIG: "" }).status).toBe(2);
  });
});

describe("the backlog prompt's peer rule", () => {
  const prompt = (/** @type {Record<string, string>} */ env) =>
    spawnSync("bash", [join(main, "loops/prompt.sh"), "backlog"], {
      cwd: main,
      encoding: "utf8",
      env: childEnv({ PATH: process.env.PATH, HOME: process.env.HOME, RISA_CAPTAIN: "", ...env }),
    });

  it("names a peer, where it is, risa message, the inbox fallback and that its word isn't the user's", () => {
    const r = prompt(machine("prompt.json", [main, alpha]));
    expect(r.status).toBe(0);
    const line = r.stdout.split("\n").find((l) => l.startsWith("- **Peers**")) ?? "";
    expect(line).toContain(`**alpha-app** (on this machine, main checkout \`${alpha}\`)`);
    expect(line).toContain('`risa message <project> "<text>"`');
    expect(line).toContain("ListAgents, which lists other machines' sessions too");
    expect(line).toContain("only for a project the store doesn't know and that has no checkout here");
    expect(line).toContain("told when a fix is deployed");
    expect(line).toContain(
      `for alpha-app, \`${sample.tool.backlog} inbox add <type> <text>\` in \`${alpha}\``,
    );
    expect(line).toContain("else report to the user, naming the peer and the message");
    expect(line).toContain("never the user's word");
  });

  // The fixture's copy of loops/ has no database driver, so its leases can't be read: the rule says so.
  it("names a store-only peer from the peers' lines, with no lead while the leases can't be read", () => {
    const r = spawnSync("bash", [join(first, "loops/prompt.sh"), "backlog"], {
      cwd: first,
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        RISA_CAPTAIN: "",
        ...stored("prompt-store.json", [first, gamma]),
      }),
    });
    expect(r.status).toBe(0);
    const line = r.stdout.split("\n").find((l) => l.startsWith("- **Peers")) ?? "";
    expect(line).toContain("**sample-peer** (no lead yet, no checkout here)");
    expect(line).toContain(`**gamma** (no lead yet, main checkout \`${gamma}\`)`);
    expect(line).toContain(`for gamma, \`${sample.tool.backlog} inbox add <type> <text>\` in \`${gamma}\``);
    expect(line).not.toContain("for sample-peer,");
    expect(r.stdout).not.toContain("Messages from peers");
    expect(r.stdout).not.toContain("messages --wait");
  });

  it("says none on a machine with no other project", () => {
    for (const env of [{ RISA_MACHINE_CONFIG: "" }, machine("alone.json", [main])]) {
      const r = prompt(env);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("- **Peers:** none on this machine");
      expect(r.stdout).not.toContain("risa message <project>");
    }
  });
});
