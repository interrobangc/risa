// The state tender's scan of the open questions (ask-rank-scan.ts), on fictional checkouts with their real
// files and a stand-in for the hub: what it reads, what it vouches for, and that whatever it can't read
// drops that project alone. That its answer is the command's is ranked-view.test.mjs's.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { cloneName } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { ageClone, makeRemote } from "../test-support/private-store-fixture.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { rankScan } from "./ask-rank-scan.ts";

const NOW = Date.parse("2026-12-20T09:00:00.000Z");
const TOPICS = [
  "## Topics",
  "",
  "| PRD | Flags | After | Hot files | Doc and notes |",
  "| --- | ----- | ----- | --------- | ------------- |",
  "| `oven` | — | — | — | — |",
  "| `bread` | — | `oven` | — | — |",
  "",
  "## Items",
  "",
].join("\n");

/** @type {string} */ let root;
/** Each checkout, [config name, main]. @type {[string, string][]} */ let checkouts;
/** Each store name's asks on the hub, or the error its listing throws. @type {Record<string, any>} */ let hub;
/** Who sits where, and the live sessions' facts, on the hub. @type {any[]} */ let seats;
/** @type {any[]} */ let presence;
/** @type {string[]} */ let log;
/** @type {ReturnType<typeof vi.fn>} */ let call;

/** A checkout named NAME, its asks on the hub under `<name>-store`, its backlog in the checkout. */
function checkout(name, { onHub = true, config = {} } = {}) {
  const main = join(root, name);
  for (const d of [".loops/.asks", ".loops/.sessions", "work"]) mkdirSync(join(main, d), { recursive: true });
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const inbox = { repo: "git@example.invalid:fleet/inbox.git", file: `${name}-store.md` };
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name, inbox, ...config }));
  writeFileSync(join(main, "work/backlog.md"), TOPICS);
  if (onHub) writeFileSync(join(main, ".loops/.asks/.on-hub"), "");
  checkouts.push([config.name ?? name, main]);
  hub[`${name}-store`] = [];
  return main;
}
const ask = (fields = {}) => ({
  id: "a1",
  kind: "question",
  session: "plan-oven",
  topic: "oven",
  text: "Rye or spelt?",
  options: [],
  blocks: "soon",
  push: "go-between",
  verdict: "now",
  verdictAt: "2026-12-20T08:05:00.000Z",
  askedAt: "2026-12-20T08:00:00.000Z",
  ...fields,
});
const record = (main, name, text = JSON.stringify({ kind: "plan", pid: 999_999 })) =>
  writeFileSync(join(main, ".loops/.sessions", `${name}.json`), text);
const scan = (env = {}) =>
  rankScan({
    checkouts,
    machine: "galley",
    now: NOW,
    env: { RISA_INBOX_STORE: join(root, "clones"), ...env },
    call: /** @type {any} */ (call),
    log: (line) => log.push(line),
  });
const RANKED = { id: "a1", urgency: "now", reasons: ["bread waits on it"], push: true };
const factOf = (name, questions) => ({
  kind: "asks-ranked",
  key: name,
  fact: { project: `${name}-store`, questions },
});

beforeEach(() => {
  root = testTempDir("ask-rank-");
  checkouts = [];
  hub = {};
  log = [];
  seats = [];
  presence = [];
  call = vi.fn(async (op, { project }) => {
    if (op === "seats.list") return { ready: true, seats };
    if (op === "facts.list") return { ready: true, rows: presence };
    if (op !== "asks.list") throw new Error(`unexpected ${op}`);
    if (hub[project] instanceof Error) throw hub[project];
    return hub[project].map((a) => ({ ask: a, machine: "galley", archived: false }));
  });
});

it("gives an empty list where no question is open, with no topics and no records read", async () => {
  const main = checkout("bakery");
  hub["bakery-store"] = [
    ask({ kind: "report" }),
    ask({ id: "a2", answeredAt: "2026-12-20T08:30:00.000Z" }),
    ask({ id: "a3", doneAt: "2026-12-20T08:30:00.000Z" }),
  ];
  // Either would drop the project if it were read.
  mkdirSync(join(main, "work/archive.md"));
  writeFileSync(join(main, "work/backlog.md"), "## Topics\n\n| Not | A table |\n| - | - |\n| x | y |\n");
  for (const holder of ["backlog", "tender", "coordinator"]) record(main, holder, "{ torn");
  checkout("cellar", { onHub: false });
  expect(await scan()).toEqual([factOf("bakery", []), factOf("cellar", [])]);
  expect(call.mock.calls).toEqual(
    ["bakery-store", "cellar-store"].map((project) => ["asks.list", { project, archived: false }]),
  );
  expect(log).toEqual([]);
});

it("ranks an open question, reading no record but its asker's and the holders'", async () => {
  const main = checkout("bakery");
  hub["bakery-store"] = [ask()];
  record(main, "slice-other-1", "{ torn");
  expect(await scan()).toEqual([factOf("bakery", [RANKED])]);
  record(main, "plan-oven");
  expect((await scan())[0].fact.questions[0].reasons).toEqual(["bread waits on it", "its session has ended"]);
  expect(log).toEqual([]);
});

it("sees who waits on a later project's question, begun after the first project's was read (RISA-5652)", async () => {
  const live = { kind: "plan", pid: process.pid, started: new Date(Date.now() - process.uptime() * 1000) };
  for (const name of ["bakery", "cellar"]) record(checkout(name), "plan-oven", JSON.stringify(live));
  hub["bakery-store"] = [ask()];
  hub["cellar-store"] = [ask({ id: "a7", topic: "flour" })];
  const listed = /** @type {any} */ (call.getMockImplementation());
  call.mockImplementation(async (op, args) => {
    if (args.project === "cellar-store") {
      const waiter = spawnGroup(
        process.execPath,
        ["-e", "setTimeout(() => {}, 60000)", "--", "ask", "--wait", "a7"],
        {
          stdio: "ignore",
        },
      );
      await new Promise((up) => waiter.once("spawn", up));
    }
    return listed(op, args);
  });
  const [bakery, cellar] = (await scan()).map(({ fact }) => fact.questions[0]);
  expect(bakery.reasons).toEqual(["bread waits on it"]);
  expect(cellar).toMatchObject({ id: "a7", urgency: "now" });
});

it("rings no phone while the user types to a backlog chat on another machine (lead-handover)", async () => {
  checkout("bakery");
  hub["bakery-store"] = [ask()];
  seats = [{ role: "backlog", machine: "pantry", lapsed: false }];
  const typed = (/** @type {number} */ min) => {
    const userAt = new Date(NOW - min * 60_000).toISOString();
    presence = [{ machine: "pantry", fact: { store: "bakery-store", session: "backlog", userAt } }];
  };
  const pushed = async () => (await scan())[0].fact.questions[0].push;
  typed(1);
  expect(await pushed()).toBe(false);
  typed(60);
  expect(await pushed()).toBe(true);
});

it("leaves a question held for a coordinator on another machine to it first (lead-handover)", async () => {
  checkout("bakery");
  hub["bakery-store"] = [ask({ for: "coordinator", askedAt: new Date(NOW - 60_000).toISOString() })];
  const pushed = async () => (await scan())[0].fact.questions[0].push;
  expect(await pushed()).toBe(true);
  seats = [{ role: "coordinator", machine: "pantry", lapsed: false }];
  expect(await pushed()).toBe(false);
});

it("gives no fact for an open question that is still a file here", async () => {
  const main = checkout("bakery", { onHub: false });
  writeFileSync(join(main, ".loops/.asks/a1.json"), JSON.stringify(ask()));
  expect(await scan()).toEqual([]);
  expect(call).not.toHaveBeenCalled();
});

it("gives no fact for a folder not on the hub whose project has an open question there, another machine's", async () => {
  checkout("bakery", { onHub: false });
  hub["bakery-store"] = [ask({ answeredAt: "2026-12-20T08:30:00.000Z" })];
  expect(await scan()).toEqual([factOf("bakery", [])]);
  hub["bakery-store"].push(ask({ id: "a2" }));
  expect(await scan()).toEqual([]);
});

const STORE = { inbox: { repo: "git@example.invalid:fleet/inbox.git", file: "bakery-store.md" } };
it.each([
  ["one store under two names", STORE],
  ["one name and one store, as two clones", { ...STORE, name: "bakery" }],
  ["one name and two stores", { name: "bakery" }],
])("gives no fact for two checkouts of %s, and says so of each", async (_, config) => {
  const main = checkout("bakery");
  const other = checkout("bakery-copy", { config });
  checkout("cellar");
  expect(await scan()).toEqual([factOf("cellar", [])]);
  expect(log).toEqual([
    expect.stringContaining(`${other} is a checkout of the same project`),
    expect.stringContaining(`${main} is a checkout of the same project`),
  ]);
});

it("takes one reading of the config: a store name changed while the hub answers mixes no two projects", async () => {
  const main = checkout("bakery");
  hub["bakery-store"] = [ask()];
  const list = call.getMockImplementation();
  call.mockImplementation(async (...a) => {
    writeFileSync(join(main, "risa.json"), "{ torn");
    return list?.(...a);
  });
  expect(await scan()).toEqual([factOf("bakery", [RANKED])]);
});

/** A checkout of the project NAME, one question open, its backlog in a git store fetched just now; the store's clone. */
function inGit(/** @type {string} */ name) {
  const remote = join(root, "store.git");
  makeRemote(remote);
  const who = { NAME: "T", EMAIL: "t@example.com" };
  for (const [key, value] of Object.entries(who))
    for (const role of ["AUTHOR", "COMMITTER"]) vi.stubEnv(`GIT_${role}_${key}`, value);
  onTestFinished(() => vi.unstubAllEnvs());
  const store = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones") } });
  store.write(`${name}/backlog.md`, () => TOPICS, "seed", { log: () => {} });
  store.renew();
  checkout(name, { config: { inbox: { repo: remote, planning: true } } });
  hub[name] = [ask()];
  return join(root, "clones", cloneName(remote));
}

it("ranks a project whose backlog is in git by the store's clone, and leaves it out, saying so once in the same words, while that is old", async () => {
  const clone = inGit("bakery");
  const fact = { project: "bakery", questions: [RANKED] };
  expect(await scan()).toEqual([{ kind: "asks-ranked", key: "bakery", fact }]);
  expect(log).toEqual([]);
  for (const min of [6, 7]) {
    const at = new Date(Date.now() - min * 60_000);
    ageClone(clone, at);
    expect(await scan()).toEqual([]);
  }
  expect(log).toEqual([expect.stringContaining("left out: its backlog's copy"), log[0]]);
  // With no question open there is nothing to rank by it.
  hub.bakery = [];
  expect(await scan()).toEqual([
    { kind: "asks-ranked", key: "bakery", fact: { project: "bakery", questions: [] } },
  ]);
  expect(log).toHaveLength(2);
});

const BREAKS = {
  "the asks can't be listed": () => (hub["bakery-store"] = new Error("the hub went away")),
  "the topics can't be read": (main) => {
    writeFileSync(join(main, "work/backlog.md"), TOPICS.replace("| Flags |", "| Pennants |"));
  },
  "its asker's record is torn": (main) => record(main, "plan-oven", "{ torn"),
  "the go-between's record is torn": (main) => record(main, "backlog", "{ torn"),
  "the tender's record is torn": (main) => record(main, "tender", "{ torn"),
  "the coordinator's record is torn": (main) => record(main, "coordinator", "{ torn"),
  "its records' folder is closed to it": (main) => {
    const dir = join(main, ".loops/.sessions");
    record(main, "tender");
    chmodSync(dir, 0o600);
    onTestFinished(() => chmodSync(dir, 0o700));
  },
  "its config is torn": (main) => writeFileSync(join(main, "risa.json"), "{ torn"),
};
it.each(Object.entries(BREAKS))("drops the project alone, and says so, when %s", async (_, broken) => {
  const main = checkout("bakery");
  checkout("cellar");
  hub["bakery-store"] = [ask()];
  hub["cellar-store"] = [ask()];
  broken(main);
  expect(await scan()).toEqual([factOf("cellar", [RANKED])]);
  expect(log).toHaveLength(1);
  expect(log[0]).toContain(`the questions of bakery (${main})`);
});

it.each(["RISA_ASK_IDLE_MIN", "RISA_TENDER_MIN", "RISA_COORDINATOR_MIN"])(
  "gives no fact for an open question while %s isn't the standard one",
  async (key) => {
    checkout("bakery");
    hub["bakery-store"] = [ask()];
    expect(await scan({ [key]: "1" })).toEqual([]);
    expect(await scan({ [key]: "" })).toEqual([factOf("bakery", [RANKED])]);
  },
);

it("reads each project's own folders, whatever the environment names", async () => {
  checkout("bakery");
  hub["bakery-store"] = [ask()];
  const elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere);
  for (const name of ["plan-oven", "backlog"]) writeFileSync(join(elsewhere, `${name}.json`), "{ torn");
  const env = { RISA_ASKS_DIR: elsewhere, RISA_SESSIONS_DIR: elsewhere };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  onTestFinished(() => vi.unstubAllEnvs());
  expect(await scan(env)).toEqual([factOf("bakery", [RANKED])]);
});
