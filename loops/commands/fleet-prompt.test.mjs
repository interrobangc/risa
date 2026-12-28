// The backlog prompt's fleet block (./fleet-prompt-lines.ts, RISA-794): two throwaway
// repos of fictional projects (bakery and orchard) on one temp machine config and a temp
// bare repo standing in for the inbox store, holding both digests, a ledger and ranks
// for bakery. Each renders `prompt.sh backlog` from the store's last fetched copy; with
// no digest or no store the render is byte-equal to one whose block's command prints
// nothing. Never ~/.risa, never the network. All projects, machines and words are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { digestOf, digestText } from "../fleet/fleet-digest.ts";
import { LEDGER_FILE, addPref, parseLedger, renderLedger } from "../scheduling/door.ts";
import { RANKS_FILE, parseRanks, renderRanks, setRank } from "../../backlog/door.ts";
import { SAMPLE_CONFIG, makeRepo } from "../sample-project/repo.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

const root = realpathSync(tempDir("fleet-prompt-"));
afterAll(() => removeTemp(root));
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
  digestText(
    digestOf({
      project,
      machine: "mac-a",
      now: Date.now(),
      facts: { rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })) },
    }),
  );
store.write("bakery.status.json", () => digest("bakery", ["bakery-1", "bakery-2"]), "digest bakery", quiet);
store.write("orchard.status.json", () => digest("orchard", ["orchard-1"]), "digest orchard", quiet);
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

// A store with no digest: an inbox file and a ranks file only.
const empty = bareStore("empty.git");
empty.store.write("pantry.md", () => "# pantry\n", "seed", quiet);
empty.store.write(RANKS_FILE, () => renderRanks(ranks), "ranks", quiet);

/** A throwaway repo of project NAME at ROOT/NAME on CONFIG, with backlog/ beside loops/. */
const project = (/** @type {string} */ name, /** @type {Record<string, any>} */ config) => {
  const main = join(root, name);
  const path = join(root, `${name}.json`);
  writeFileSync(path, JSON.stringify({ ...sample, name, ...config }));
  makeRepo(main, { config: path });
  copyBacklog(main);
  return main;
};
const bakery = project("bakery", { inbox: { repo: remote } });
const orchard = project("orchard", { inbox: { repo: remote } });
const pantry = project("pantry", { inbox: { repo: empty.remote } });
const loner = project("loner", {});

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
const lineOf = (/** @type {string} */ text, /** @type {string} */ head) =>
  text.split("\n").find((l) => l.startsWith(head));

/** The rule's parts each render must hold. */
const expectRule = (/** @type {string} */ out) => {
  for (const c of [
    `\`${cmd} fleet brief\``,
    `\`${cmd} fleet\``,
    `\`${cmd} fleet answer <project> <ask id> <option>\``,
    `\`${cmd} fleet prefer "<their words>"`,
    `\`${cmd} fleet rank <project>[/<topic>] … --why "<why>" --source opus\``,
    "`--source user` only for a decision the user stated",
    "The answer is the user's, never yours.",
    "two charters conflict and the ledger doesn't settle it",
    "a call would stop a running lane",
    "a skeptic sent a call back twice",
    "the never list",
    "charters (propose an edit, never write one)",
    `\`${cmd} prompt skeptic hard --evidence <file> > <brief file>\``,
    `\`${cmd} skeptic run --kind hard --model fable `,
    `\`${cmd} skeptic record --kind hard --verdict decide|user`,
    "--trigger charters|running|sent-back",
    `\`${cmd} ask --decided --skeptic <id>\``,
    "`--source fable --hard <id>`",
    "--skeptic <id>` as any question",
    "take `--waits` and are always the user's",
    `goes to that project's backlog session by \`${cmd} message <project> --to backlog\``,
    "as the peers line says (each project keeps its own standing on the machine that leads it; a message waits while one reopens)",
  ])
    expect(out).toContain(c);
  // The HARD triggers moved off the user's line onto Fable's.
  const users = lineOf(out, "  - **The user's:**") ?? "";
  expect(users).toContain("the never list");
  // RISA-2587: an account's budget and lane shares move only on the user's order.
  const decide = lineOf(out, "  - **Yours to decide:**") ?? "";
  expect(decide).toContain("order within a project, holds, and what a ledger entry covers");
  expect(decide).not.toContain("fleet budget");
  expect(decide).not.toContain("--lanes");
  expect(users).toContain(
    `\`${cmd} fleet budget <account> <lanes> --why "<the order's ledger entry id and why>" --source user\``,
  );
  expect(users).toContain(
    `\`${cmd} fleet rank <project> --lanes <n> … --source user --cites <entry id>\`; never a hand-set cap per project`,
  );
  expect(users).toContain("propose as a question for the user");
  const budgets = out.split("\n").filter((l) => l.includes("fleet budget"));
  expect(budgets.length).toBeGreaterThan(0);
  for (const l of budgets) expect(l).not.toMatch(/fleet budget[^`]*--source (opus|fable)/);
  expect(out).not.toMatch(/fleet budget[^`]*--source opus/);
  expect(users).not.toContain("HARD");
  expect(users).not.toContain("a call would stop a running lane");
  expect(lineOf(out, "  - **HARD calls go to Fable:**")).toContain("a skeptic sent a call back twice");
};
/** The peers and jobs lines are OUT's as in the stubbed render BASE. */
const expectPeersKept = (/** @type {string} */ out, /** @type {string} */ base) => {
  for (const head of ["- **Peers", "- **Long work runs as a job**"]) {
    expect(lineOf(base, head)).toBeTruthy();
    expect(lineOf(out, head)).toBe(lineOf(base, head));
  }
};

describe("the backlog prompt's fleet block", () => {
  it("a project with ranks renders the rule and its ranks line, each why and writer", () => {
    const out = render(bakery);
    expectRule(out);
    expectPeersKept(out, stubbed(bakery));
    const line = lineOf(out, "- **Ranks set for bakery:**") ?? "";
    expect(line).toContain("r1 bakery-2: order 1, why: the holiday loaf (opus, by mac-b (orchard, backlog))");
    expect(line).toContain(
      "r2 (project): lanes 2, why: the user wants two lanes here (user, by mac-a (bakery, backlog))",
    );
    expect(line).not.toContain("an old hold");
    // The block follows the jobs and go-between lines, and the rule comes before the ranks.
    const lines = out.split("\n");
    const messages = lines.findIndex((l) => l.startsWith("- **Long work runs as a job**"));
    expect(out).not.toContain("Messages from peers");
    const at = lines.findIndex((l) => l.startsWith("- **The go-between**"));
    expect(at).toBe(messages + 1);
    expect(lines[at + 1]).toMatch(/^- \*\*The fleet\*\*/);
    expect(lines.findIndex((l) => l.startsWith("- **Ranks set for"))).toBeGreaterThan(at + 1);
  });

  it("a project with no ranks renders the rule and no ranks line", () => {
    const out = render(orchard);
    expectRule(out);
    expectPeersKept(out, stubbed(orchard));
    expect(out).not.toContain("Ranks set for");
  });

  it("a store with no digest, and no store, render byte-equal to the block printing nothing", () => {
    const pantryEnv = { RISA_MACHINE_CONFIG: machineConfig("pantry.json", [pantry, loner]) };
    const withEmpty = render(pantry, pantryEnv);
    expect(withEmpty).toBe(stubbed(pantry, pantryEnv));
    expect(withEmpty).not.toContain("The fleet");
    const lonerEnv = {
      RISA_MACHINE_CONFIG: machineConfig("loner.json", [loner]),
      RISA_INBOX_STORE: join(root, "no-clones"),
    };
    const alone = render(loner, lonerEnv);
    expect(alone).toBe(stubbed(loner, lonerEnv));
    expect(alone).not.toContain("The fleet");
    expect(lineOf(alone, "- **Long work runs as a job**")).toBeTruthy();
    expect(alone).not.toContain("messages --wait");
  });

  it("makes no network call: a rank pushed after the last fetch isn't shown, and a moved remote still renders", () => {
    const before = render(bakery);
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
    expect(render(bakery)).toBe(before);
    const moved = join(root, "store-moved.git");
    renameSync(remote, moved);
    try {
      const out = render(bakery);
      expect(out).toBe(before);
      expect(lineOf(out, "- **Ranks set for bakery:**")).toContain("the holiday loaf");
    } finally {
      renameSync(moved, remote);
    }
  });
});
