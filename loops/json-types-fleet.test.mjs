// The fleet and backlog JSON types (types/json.d.mts) against what Risa really makes: a
// digest digestOf builds from built facts (and one the 64 KB cut shortened), and the rows
// `backlog list --all --json` prints on a temp backlog, read with declaredFields
// (test-support/test-type-fields.mjs).
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DIGEST_MAX_BYTES, digestOf, parseDigest } from "./fleet/fleet-digest.ts";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { declaredFields, fieldDrift } from "./test-support/test-type-fields.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const JSON_TYPES = new URL("../types/json.d.mts", import.meta.url).pathname;
const NOW = Date.parse("2026-11-29T12:00:00Z");
const types = declaredFields(JSON_TYPES);
const required = (/** @type {import("./test-support/test-type-fields.mjs").Fields} */ fields) =>
  Object.keys(fields).filter((k) => !fields[k].optional);

/** A digest of a fictional project with every part filled: each nested list has a member. */
const digest = (/** @type {Record<string, any>} */ over = {}) =>
  digestOf({
    project: "sample",
    machine: "mac-a",
    account: "personal",
    release: "0.9.1",
    running: "0.9.1",
    now: NOW,
    facts: {
      rows: [
        { topic: "pantry", state: "running", flags: [], after: [], waiting: 2 },
        {
          topic: "garnish",
          state: "hold",
          flags: ["hold"],
          after: ["pantry"],
          waiting: 0,
          held: { date: "2026-11-20", why: "waits on the menu" },
        },
      ],
      asks: [
        {
          id: "a7",
          kind: "question",
          topic: "pantry",
          session: "prd-pantry",
          text: "Which shelf takes the jars?",
          options: ["top", "bottom"],
          recommended: "top",
          askedAt: "2026-11-29T11:00:00Z",
          defaultAt: "2026-11-29T11:30:00Z",
          answer: "top",
          answeredAt: "2026-11-29T11:10:00Z",
          defaulted: false,
        },
      ],
      paused: false,
      drain: { state: "normal" },
      caps: { prds: 3 },
    },
    choice: { action: "start", topic: "pantry", why: "a slot is free" },
    usage: { known: true, fiveHour: { percent: 40 }, sevenDay: { percent: 12 }, resetsAt: NOW + 3_600_000 },
    items: [
      { id: "SAMPLE-1", type: "feature", title: "Jars on the top shelf", status: "triaged", prd: "pantry" },
      { id: "SAMPLE-2", type: "bug", title: "The basil wilts", status: "blocked", prd: "", waits: "OTHER-4" },
    ],
    charter: "Ship the pantry before the holidays.",
    offer: { topic: "garnish", at: "2026-11-29T11:59:00Z", needs: ["lane"] },
    prefix: "SAMPLE",
    ...over,
  });

describe("FleetDigest", () => {
  it("declares the fields of a digest digestOf builds, requiring only the core", () => {
    const d = digest();
    for (const part of [
      d.usage,
      d.next,
      d.offer,
      d.charter,
      d.rows[1].held,
      d.asks[0].answer,
      d.items.list[1].waits,
    ])
      expect(part).toBeTruthy();
    expect(fieldDrift("FleetDigest", types.FleetDigest, d)).toEqual([]);
    expect(required(types.FleetDigest)).toEqual(["v", "project", "machine", "at"]);
  });

  it("declares the fields of a digest the 64 KB cut shortened", () => {
    const asks = Array.from({ length: 400 }, (_, i) => ({
      id: `a${i}`,
      kind: i % 2 ? "report" : "question",
      topic: null,
      text: "x".repeat(300),
      askedAt: new Date(NOW - i * 60_000).toISOString(),
    }));
    const d = digest({ facts: { rows: [], asks, caps: {} } });
    expect(d.cut).toEqual(["items", "asks"]);
    expect(d.asks.some((a) => a.textCut)).toBe(true);
    expect(JSON.stringify(d).length).toBeLessThanOrEqual(DIGEST_MAX_BYTES);
    expect(fieldDrift("FleetDigest", types.FleetDigest, d)).toEqual([]);
  });

  it("still holds a digest an older release wrote, missing any field but the core", () => {
    const d = digest();
    for (const key of Object.keys(d).filter((k) => types.FleetDigest[k].optional)) {
      const { [key]: _gone, ...older } = d;
      const parsed = parseDigest(JSON.stringify(older), "sample.status.json");
      expect(fieldDrift(`FleetDigest without ${key}`, types.FleetDigest, parsed)).toEqual([]);
    }
  });
});

const BACKLOG = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`pantry\` | — | — | — | the pantry |

## Items

### B-1 · feature · Jars on the top shelf

- status: triaged
- prd: pantry
- owner:
- commit:
- notify: other

Its notes.

### B-2 · bug · The basil wilts

- status: blocked
- prd:
- owner:
- commit:
- waits: OTHER-4
`;

const ARCHIVE = `# Backlog archive

## Items

### B-3 · chore · Sweep the kitchen

- status: dropped
- prd:
- owner:
- commit:
`;

describe("BacklogRow", () => {
  it("declares the fields of the rows backlog list --all --json prints, archived ones too", () => {
    const repo = join(realpathSync(testTempDir("json-types-backlog-")), "repo");
    mkdirSync(join(repo, "plans"), { recursive: true });
    const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
      const r = runGroup(cmd, args, {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, BACKLOG_BY: "", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test" },
      });
      if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
      return String(r.stdout);
    };
    run("git", ["init", "-q", "-b", "main"]);
    writeFileSync(join(repo, "plans/backlog.md"), BACKLOG);
    writeFileSync(join(repo, "plans/backlog-archive.md"), ARCHIVE);
    copyBacklog(repo);
    const rows = JSON.parse(
      run("node", [join(repo, "loops/commands/backlog-front.ts"), "list", "--all", "--json"]),
    );
    expect(rows.map((/** @type {any} */ r) => r.id)).toEqual(["B-1", "B-2", "B-3"]);
    expect(rows[0].notify).toBe("other");
    expect(rows[1].waits).toBe("OTHER-4");
    expect(rows[2].archived).toBe(true);
    expect(
      rows.flatMap((/** @type {any} */ r) => fieldDrift(`BacklogRow ${r.id}`, types.BacklogRow, r)),
    ).toEqual([]);
    expect(required(types.BacklogRow)).toEqual(["id", "type", "title", "status", "prd", "owner", "commit"]);
  });
});
