// The state tender's tail facts (tender-tails.ts tailFacts, through tenderFacts): one `tail`
// fact per live session with a transcript, its turns read again only when the file changed,
// and none for a session that has ended. The repo, sessions and machine are fictional.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tenderFacts } from "./tender-facts.ts";
import { tailFacts } from "./tender-tails.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const line = (text) =>
  `${JSON.stringify({ type: "user", timestamp: "2026-12-01T09:00:00.000Z", message: { content: text } })}\n`;

it("gives one tail fact per live session with a transcript, and none for one without or ended", () => {
  const home = testTempDir("state-tender-tail-");
  const path = join(home, "sample");
  mkdirSync(path);
  const file = join(home, "backlog.jsonl");
  writeFileSync(file, line("plot a course"));
  let rows = [
    { name: "backlog", transcript: file },
    { name: "coordinator", transcript: null },
  ];
  const cache = new Map();
  const tails = () =>
    tenderFacts(stubScanners({ activity: () => rows }), {
      env: { HOME: home },
      machine: { path: join(home, "machine.json"), repos: [{ path }] },
      cache,
      accounts: () => [],
      log: () => {},
    }).filter((f) => f.kind === "tail");
  expect(tails()).toEqual([
    {
      kind: "tail",
      key: "sample/backlog",
      fact: {
        project: "sample",
        session: "backlog",
        turns: [{ role: "user", text: "plot a course", at: "2026-12-01T09:00:00.000Z" }],
      },
    },
  ]);
  rows = [];
  expect(tails()).toEqual([]);
  expect([...cache.keys()].filter((k) => k.startsWith("tail"))).toEqual([]);
});

it("reads an unchanged transcript once, and a grown one again", () => {
  const file = join(testTempDir("state-tender-tail-"), "backlog.jsonl");
  writeFileSync(file, line("one"));
  const rows = [{ name: "backlog", transcript: file }];
  const cache = new Map();
  let reads = 0;
  const read = () => {
    reads++;
    return [{ role: "user", text: `read ${reads}`, at: null }];
  };
  const turns = () => tailFacts(rows, "sample", cache, () => {}, read)[0].fact.turns[0].text;
  expect(turns()).toBe("read 1");
  expect(turns()).toBe("read 1");
  expect(reads).toBe(1);
  appendFileSync(file, line("two"));
  expect(turns()).toBe("read 2");
  expect(reads).toBe(2);
});

it("drops a project's cached turns once its scan fails or its repo goes (RISA-3858)", () => {
  const home = testTempDir("state-tender-tail-");
  const repos = ["sample", "galley"].map((name) => {
    const path = join(home, name);
    mkdirSync(path);
    const transcript = join(home, `${name}.jsonl`);
    writeFileSync(transcript, line(`hello from ${name}`));
    return { name, path, transcript };
  });
  const cache = new Map();
  const tails = (configured, failing = "") =>
    tenderFacts(
      stubScanners({
        activity: ({ path }) => {
          const { name, transcript } = repos.find((r) => r.path === path);
          if (name === failing) throw new Error("the fictional scan broke");
          return [{ name: "backlog", transcript }];
        },
      }),
      {
        env: { HOME: home },
        machine: { path: join(home, "machine.json"), repos: configured.map(({ path }) => ({ path })) },
        cache,
        accounts: () => [],
        log: () => {},
      },
    ).filter((f) => f.kind === "tail");
  const cached = () => [...cache.keys()].filter((k) => k.startsWith("tail")).length;
  expect(tails(repos)).toHaveLength(2);
  expect(cached()).toBe(2);
  expect(tails(repos, "galley").map((f) => f.key)).toEqual(["sample/backlog"]);
  expect(cached()).toBe(1);
  expect(tails([])).toEqual([]);
  expect(cached()).toBe(0);
});
