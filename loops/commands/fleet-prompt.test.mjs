// The backlog prompt's fleet block (./fleet-prompt-lines.ts, RISA-794): two throwaway
// repos of fictional projects (bakery and orchard) on one temp machine config and a temp
// bare repo standing in for the inbox store, holding a ledger and ranks for bakery, both digests
// on a hub. What the block says is its command's, `fleet prompt-lines`, run in this process; bakery's whole
// `prompt.sh backlog` is rendered with it, and once with that command printing nothing. That a render goes on
// when the command fails is prompt-front.test.mjs's. Never ~/.risa, never the network. All projects, machines and words are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { storeFor } from "../store/private-store-write.ts";
import { digestOf } from "../fleet/fleet-digest.ts";
import { LEDGER_FILE, addPref, parseLedger, renderLedger } from "../scheduling/door.ts";
import { RANKS_FILE, parseRanks, renderRanks, setRank } from "../../backlog/door.ts";
import { sectionOf } from "../shared/headings.ts";
import { commandsOf } from "../testing/heavy-command.ts";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { ROOT, copyBacklog } from "../test-support/test-backlog-files.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { wordIn } from "./answer-word.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { freshHub, linkHubClients, setDigest } from "../test-support/test-hub.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());
const FLEET = new URL("./fleet-front.ts", import.meta.url).pathname;
const compileCache = useCompileCache();

const root = realpathSync(tempDir("fleet-prompt-"));
afterAll(() => removeTemp(root));
linkHubClients(root);
const { url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub"));
afterAll(dropHub);
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const cmd = sample.tool.prd;

// The store's commits need a git identity: the temp HOME hides the user's (and CI's
// `git config --global`), and git on Linux won't guess one from the host name.
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const quiet = { log: () => {} };
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };

/** A bare repo at ROOT/NAME standing in for an inbox store; its writer. */
const bareStore = (/** @type {string} */ name) => {
  const remote = join(root, name);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(root, "writer-home"),
    RISA_INBOX_STORE: join(root, `${name}-writer`),
  };
  return { remote, store: storeFor(remote, { env }) };
};
const { remote, store } = bareStore("store.git");
const digest = (/** @type {string} */ project, /** @type {string[]} */ topics) =>
  digestOf({
    project,
    machine: "mac-a",
    now: Date.now(),
    facts: { rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })) },
  });
await setDigest(hubUrl, digest("bakery", ["bakery-1", "bakery-2"]));
await setDigest(hubUrl, digest("orchard", ["orchard-1"]));
const { ledger } = addPref(parseLedger(null), {
  text: "Bread before the holidays.",
  scope: "bakery",
  by: BY,
});
store.write(LEDGER_FILE, () => renderLedger(ledger), "ledger", quiet);
let ranks = parseRanks(null);
ranks = setRank(ranks, {
  project: "bakery",
  topic: "bakery-2",
  order: 1,
  why: "the holiday loaf",
  cites: ["p1"],
  source: "opus",
  by: BY,
}).ranks;
ranks = setRank(ranks, {
  project: "bakery",
  topic: null,
  lanes: 2,
  why: "the user wants two lanes here",
  source: "user",
  by: { machine: "mac-a", project: "bakery", session: "backlog" },
}).ranks;
// A rank on a topic bakery's digest no longer lists: closed, so not in the line.
ranks = setRank(ranks, {
  project: "bakery",
  topic: "bakery-0",
  hold: true,
  why: "an old hold",
  source: "opus",
  by: BY,
}).ranks;
store.write(RANKS_FILE, () => renderRanks(ranks), "ranks", quiet);

// A fleet with no digest: a hub of its own, and a store of an inbox file and a ranks file only.
const emptyHub = await freshHub(join(root, "empty-hub"));
afterAll(emptyHub.drop);
const empty = bareStore("empty.git");
empty.store.write("pantry.md", () => "# pantry\n", "seed", quiet);
empty.store.write(RANKS_FILE, () => renderRanks(ranks), "ranks", quiet);

/** Project NAME's folder at ROOT/NAME, holding its config alone: CONFIG over the sample's. */
const folder = (/** @type {string} */ name, /** @type {Record<string, any>} */ config) => {
  const main = join(root, name);
  mkdirSync(main);
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name, ...config }));
  return main;
};
/** A throwaway repo of project NAME at ROOT/NAME on CONFIG, with backlog/ beside loops/. */
const project = (/** @type {string} */ name, /** @type {Record<string, any>} */ config) => {
  const main = join(root, name);
  const path = join(root, `${name}.json`);
  writeFileSync(path, JSON.stringify({ ...sample, name, ...config }));
  makeRepo(main, { config: path });
  copyBacklog(main);
  cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
  return main;
};
const bakery = project("bakery", { inbox: { repo: remote } });
const orchard = folder("orchard", { inbox: { repo: remote } });
const pantry = folder("pantry", { inbox: { repo: empty.remote } });
const loner = folder("loner", {});

const machineConfig = (/** @type {string} */ file, /** @type {string[]} */ repos) => {
  const path = join(root, file);
  writeFileSync(path, JSON.stringify({ repos: repos.map((p) => ({ path: p })) }));
  return path;
};
const clones = join(root, "clones");
const env = childEnv({
  ...compileCache(root),
  PATH: process.env.PATH ?? "",
  HOME: join(root, "home"),
  ...IDENTITY,
  RISA_CAPTAIN: "Nechayev",
  RISA_MACHINE_NAME: "mac-a",
  RISA_MACHINE_CONFIG: machineConfig("machine.json", [bakery, orchard]),
  RISA_INBOX_STORE: clones,
  RISA_HUB_URL: hubUrl,
});
// The render reads the last fetched copy: fetch it once, as the message watcher would.
storeFor(remote, { env }).names();
storeFor(empty.remote, { env }).names();

/** `prompt.sh backlog` in MAIN on ENV (EXTRA added). */
const render = (/** @type {string} */ main, /** @type {Record<string, string>} */ extra = {}) => {
  const r = spawnSync("bash", [join(main, "loops/prompt.sh"), "backlog"], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
  expect(r.status).toBe(0);
  return r.stdout;
};
/** MAIN's render with the block's command stubbed to print nothing. */
const stubbed = (/** @type {string} */ main, /** @type {Record<string, string>} */ extra = {}) => {
  const file = join(main, "loops/commands/fleet-front.ts");
  const real = readFileSync(file, "utf8");
  writeFileSync(file, "");
  try {
    return render(main, extra);
  } finally {
    writeFileSync(file, real);
  }
};
/** What the block's command prints in MAIN on ENV (EXTRA added). */
const block = async (/** @type {string} */ main, /** @type {Record<string, string>} */ extra = {}) => {
  const how = { cwd: main, env: { ...env, ...extra } };
  const r = await runInProc(FLEET, ["prompt-lines", "--main", main], how);
  expect(r).toMatchObject({ status: 0, err: "" });
  return r.out;
};
const lineOf = (/** @type {string} */ text, /** @type {string} */ head) =>
  text.split("\n").find((l) => l.startsWith(head));

/** Whose each decision is (RISA-2587), in OUT and in the desk skill it points to. */
const expectRule = (/** @type {string} */ out) => {
  expect(out).toContain(`\`${cmd} doc desk\``);
  const users = lineOf(out, "  - **The user's:**") ?? "";
  const decide = lineOf(out, "  - **Yours to decide,**") ?? "";
  expect(users).toContain("budget");
  expect(decide).not.toBe("");
  expect(decide).not.toContain("budget");
  expect(users).not.toContain("HARD");
  expect(lineOf(out, "  - **HARD calls go to Fable:**")).toBeDefined();
};

describe("the desk skill's fleet section", () => {
  const desk = readFileSync(new URL("../plugin/skills/desk/SKILL.md", import.meta.url), "utf8");
  const fleet = sectionOf(desk, "The fleet") ?? "";

  it("names the commands of each decision, and records a HARD call before it acts", () => {
    for (const c of [
      "`risa fleet brief`",
      "`risa fleet prefer ",
      "`risa skeptic run --kind hard --model fable ",
      "`risa skeptic record --kind hard --verdict decide|user",
      "--trigger charters|running|sent-back",
      "`risa ask --decided --skeptic <id>`",
      "`--source fable --hard <id>`",
    ])
      expect(fleet).toContain(c);
  });

  it("answers another project's ask with the user's own words (RISA-5942)", () => {
    const answers = [...fleet.matchAll(/`risa fleet answer [^`]*/g)].map(([c]) => c);
    expect(answers.length).toBeGreaterThan(0);
    // Its arguments split as the shell does, read by the command's own reader (RISA-5994). Words with a space
    // between them are one argument only where they are quoted.
    for (const c of answers)
      for (const args of commandsOf(c.slice(1)))
        expect(wordIn(args).word, c).toEqual({ said: expect.stringMatching(/\S\s+\S/) });
  });

  it("sets a budget only with the user as its source", () => {
    const budgets = [...fleet.matchAll(/fleet budget <[^`]*/g)].map(([c]) => c);
    expect(budgets.length).toBeGreaterThan(0);
    for (const c of budgets) expect(c).toContain("--source user");
  });
});

/** The peers and jobs lines are OUT's as in the stubbed render BASE. */
const expectPeersKept = (/** @type {string} */ out, /** @type {string} */ base) => {
  for (const head of ["- **Peers", "- **Long work and waits**"]) {
    expect(lineOf(base, head)).toBeTruthy();
    expect(lineOf(out, head)).toBe(lineOf(base, head));
  }
};

describe("the backlog prompt's fleet block", () => {
  /** Bakery's prompt, as the first case rendered it. */
  let rendered = "";

  it("a project with ranks renders the rule and its ranks line, each why and writer", () => {
    const out = (rendered = render(bakery));
    expectRule(out);
    // With nothing from the block's command, the rest stands as it was.
    const bare = stubbed(bakery);
    expectPeersKept(out, bare);
    expect(bare).not.toContain("The fleet");
    expect(bare).not.toContain("messages --wait");
    const line = lineOf(out, "- **Ranks set for bakery:**") ?? "";
    expect(line).toMatch(/r1 bakery-2: order 1\b.*the holiday loaf.*opus.*mac-b \(orchard, backlog\)/);
    expect(line).toMatch(
      /r2 \(project\): lanes 2\b.*the user wants two lanes here.*mac-a \(bakery, backlog\)/,
    );
    expect(line).not.toContain("an old hold");
    // The block follows the long-work line, and the rule comes before the ranks.
    const lines = out.split("\n");
    const messages = lines.findIndex((l) => l.startsWith("- **Long work and waits**"));
    expect(out).not.toContain("Messages from peers");
    const at = lines.findIndex((l) => l.startsWith("- **The fleet**"));
    expect(at).toBeGreaterThan(messages);
    expect(lines.findIndex((l) => l.startsWith("- **Ranks set for"))).toBeGreaterThan(at);
  });

  it("a project with no ranks renders the rule and no ranks line", async () => {
    const out = await block(orchard);
    expectRule(out);
    expect(out).not.toContain("Ranks set for");
  });

  it("a store with no digest, and no store, put nothing in the prompt", async () => {
    const pantryEnv = {
      RISA_MACHINE_CONFIG: machineConfig("pantry.json", [pantry, loner]),
      RISA_HUB_URL: emptyHub.url,
    };
    expect(await block(pantry, pantryEnv)).toBe("");
    const lonerEnv = {
      RISA_MACHINE_CONFIG: machineConfig("loner.json", [loner]),
      RISA_INBOX_STORE: join(root, "no-clones"),
    };
    expect(await block(loner, lonerEnv)).toBe("");
  });

  it("asks no store over the network: a rank pushed after the last fetch isn't shown, and a moved remote still renders", async () => {
    const before = await block(bakery);
    expect(lineOf(before, "- **Ranks set for bakery:**")).toContain("the holiday loaf");
    store.write(
      RANKS_FILE,
      (t) =>
        renderRanks(
          setRank(parseRanks(t), {
            project: "bakery",
            topic: "bakery-1",
            hold: true,
            why: "pushed later",
            source: "opus",
            by: BY,
          }).ranks,
        ),
      "a later rank",
      quiet,
    );
    expect(await block(bakery)).toBe(before);
    const moved = join(root, "store-moved.git");
    renameSync(remote, moved);
    try {
      expect(render(bakery)).toBe(rendered);
    } finally {
      renameSync(moved, remote);
    }
  });
});
