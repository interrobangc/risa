// Fable's fleet writes (RISA-1160): `risa fleet rank` and `fleet budget` with `--source
// fable` name a filed Fable decision (`--hard <id>`, a hard skeptic record spent with
// `ask --decided`). Runs the fleet CLI from one fictional machine (mac-a) against a temp
// bare repo standing in for the inbox store, holding two fictional projects' digests on
// the account "work", and a temp skeptic dir written with recordVerdict and spent with
// useRecord. Never ~/.risa. All projects, machines, accounts and words are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { digestOf, digestText } from "../fleet/fleet-digest.ts";
import { questionHash, recordVerdict, useRecord } from "../review/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const FLEET = fileURLToPath(new URL("./fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-hard-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);

// The home dispatchers' digests: bakery (bakery-1) and orchard (flavor-3, flavor-4), on "work".
const writer = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "digest-clones") } });
const publish = (/** @type {string} */ project, /** @type {string[]} */ topics) =>
  writer.write(
    `${project}.status.json`,
    () =>
      digestText(
        digestOf({
          project,
          machine: "mac-a",
          account: "work",
          now: Date.now(),
          facts: {
            rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })),
          },
        }),
      ),
    `digest ${project}`,
    { log: () => {} },
  );
publish("bakery", ["bakery-1"]);
publish("orchard", ["flavor-3", "flavor-4"]);

// The skeptic store: hard records, the question Fable answered.
const skepticDir = join(root, "skeptic");
const TOPIC = "orchard-fleet";
const QUESTION = "Two charters disagree on flavor-3: hold it or run it?";
const OFFERS = ["hold", "run"];
/** A hard record: Fable's VERDICT (a decide chooses "hold"), trigger charters. */
const hard = (/** @type {"decide" | "user"} */ verdict) =>
  recordVerdict(skepticDir, {
    kind: "hard",
    verdict,
    why: "the newer charter settles it",
    topic: TOPIC,
    question: QUESTION,
    offers: OFFERS,
    askerClass: "defaults",
    option: verdict === "decide" ? "hold" : null,
    trigger: "charters",
  }).id;
/** Spends ID as `ask --decided` does. */
const file = (/** @type {string} */ id) =>
  useRecord(skepticDir, id, {
    use: "decided",
    topic: TOPIC,
    questionHash: questionHash(QUESTION, OFFERS),
    chose: "hold",
    askerClass: "defaults",
  });

const dir = join(root, "mac-a", "orchard");
mkdirSync(dir, { recursive: true });
writeFileSync(
  join(dir, "risa.json"),
  JSON.stringify({ ...sample, name: "orchard", inbox: { repo: remote } }),
);
const machineConfig = join(root, "mac-a", "machine.json");
writeFileSync(machineConfig, JSON.stringify({ repos: [{ path: dir }] }));
const ENV = toolChildEnv({
  RISA_CONFIG: SAMPLE_CONFIG,
  PATH: process.env.PATH ?? "",
  HOME: join(root, "mac-a", "home"),
  // The store's commits need a git identity: the temp HOME hides the user's.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  RISA_MACHINE_CONFIG: machineConfig,
  RISA_MACHINE_NAME: "mac-a",
  RISA_INBOX_STORE: join(root, "mac-a", "clones"),
  RISA_SESSION: "backlog",
  RISA_SKEPTIC_DIR: skepticDir,
});
const fleet = (/** @type {string[]} */ args, env = ENV) =>
  spawnSync("node", [FLEET, "--main", dir, ...args], { encoding: "utf8", env });
const ok = (/** @type {string[]} */ args) => {
  const r = fleet(args);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return /** @type {string} */ (r.stdout);
};
/** Runs ARGS and expects a one-line refusal; its stderr. */
const refused = (/** @type {string[]} */ args, env = ENV) => {
  const r = fleet(args, env);
  expect(r.status).toBe(1);
  expect(r.stderr.trim().split("\n")).toHaveLength(1);
  return /** @type {string} */ (r.stderr);
};
const ranksNow = () => JSON.parse(ok(["ranks", "--json"]));
const budgetsNow = () => JSON.parse(ok(["budget", "--json"]));
const HOLD = ["rank", "orchard/flavor-3", "--hold", "--why", "flavor-3 waits", "--source", "fable"];

describe("a --source fable write names a filed Fable decision", () => {
  /** @type {string} */
  let id;

  it("refuses --source fable without --hard, writing nothing", () => {
    expect(refused(HOLD)).toContain(
      "not recorded: --source fable needs --hard <id>, a Fable decision filed with ask --decided",
    );
    expect(ranksNow()).toEqual([]);
  });

  it("refuses an unfiled decide, then sets the rank once it is filed, listed under Decided for you", () => {
    id = hard("decide");
    expect(refused([...HOLD, "--hard", id])).toContain(
      `not recorded: ${id} isn't filed yet: ask --decided --skeptic ${id} first`,
    );
    expect(ranksNow()).toEqual([]);
    file(id);
    expect(ok([...HOLD, "--hard", id])).toBe(
      `set r1 orchard/flavor-3: hold (fable, mac-a (orchard, backlog)): flavor-3 waits (HARD charters, ${id})\n`,
    );
    expect(ranksNow()[0]).toMatchObject({ source: "fable", why: `flavor-3 waits (HARD charters, ${id})` });
    const view = ok([]);
    expect(view.slice(view.indexOf("Decided for you"))).toMatch(
      new RegExp(
        `\\n {2}r1 orchard/flavor-3: hold \\(fable, mac-a \\(orchard, backlog\\), \\d+s ago\\): flavor-3 waits \\(HARD charters, ${id}\\)`,
      ),
    );
    // One filed decision covers every write it needs within its hour.
    expect(
      ok([
        "rank",
        "orchard/flavor-4",
        "--hold",
        "--why",
        "after flavor-3",
        "--source",
        "fable",
        "--hard",
        id,
      ]),
    ).toMatch(new RegExp(`^set r2 orchard/flavor-4: hold \\(fable, .*\\(HARD charters, ${id}\\)\\n$`));
  });

  it("refuses --hard with another source, a hard user record, and no skeptic dir", () => {
    expect(
      refused(["rank", "orchard/flavor-3", "--hold", "--why", "x", "--source", "opus", "--hard", id]),
    ).toContain(`not recorded: --hard ${id} goes with --source fable, not --source opus`);
    const user = hard("user");
    expect(refused([...HOLD, "--hard", user])).toContain(
      `not recorded: ${user} is Fable's user: the call is the user's`,
    );
    const { RISA_SKEPTIC_DIR: _, ...noDir } = ENV;
    expect(refused([...HOLD, "--hard", id], noDir)).toContain(
      "not recorded: RISA_SKEPTIC_DIR isn't set (run this through risa)",
    );
    expect(ranksNow().map((/** @type {any} */ r) => r.id)).toEqual(["r1", "r2"]);
  });

  it("fleet budget takes the same --hard: set with the why's suffix, refused without it", () => {
    const budget = ["budget", "work", "2", "--why", "two lanes on work", "--source", "fable"];
    expect(refused(budget)).toContain("not recorded: --source fable needs --hard <id>");
    expect(budgetsNow()).toEqual([]);
    expect(ok([...budget, "--hard", id])).toBe(
      `set b1 work: 2 lanes (fable, mac-a (orchard, backlog)): two lanes on work (HARD charters, ${id})\n`,
    );
    expect(budgetsNow()[0]).toMatchObject({
      source: "fable",
      why: `two lanes on work (HARD charters, ${id})`,
    });
    expect(ok(["help"])).toContain("--hard <id>");
  });
});
