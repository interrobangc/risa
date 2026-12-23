// checkpoint-due.ts: the held follow-on rows due their checkpoint, pure and as a command
// on a throwaway repo's registry (the fixture project's config, RISA_CONFIG).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dueCheckpoints, dueLine } from "./checkpoint-due.ts";
import { checkpointWhy } from "../../backlog/door.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./checkpoint-due.ts", import.meta.url).pathname;

/** A row in the `prd list --json` shape. */
const row = (topic, { after = [], state = "planned", hold, why } = {}) => ({
  topic,
  flags: [...(hold ? ["hold"] : []), ...(state === "done" ? ["done"] : [])],
  ...(why !== undefined ? { held: { date: "2026-11-30", why } } : {}),
  after,
  hot: [],
  notes: "",
  state: hold ? "hold" : state,
});
const follow = (topic, after, extra = {}) =>
  row(topic, {
    after,
    hold: true,
    why: checkpointWhy(`the backlog planner: follows ${after[0]}`),
    ...extra,
  });
const due = (rows, archived = [], opts) => dueCheckpoints(rows, archived, opts).map((r) => r.topic);

describe("dueCheckpoints", () => {
  it("a held row with the marker is due once its after is done or archived, not while it runs", () => {
    const rows = [
      row("alpha", { state: "done" }),
      row("beta", { state: "running" }),
      follow("alpha-more", ["alpha"]),
      follow("beta-more", ["beta"]),
      follow("gamma-more", ["gamma"]),
    ];
    expect(due(rows)).toEqual(["alpha-more"]);
    expect(due(rows, ["gamma"])).toEqual(["alpha-more", "gamma-more"]);
  });

  it("a held row without the marker, and an unheld row, are never due", () => {
    const rows = [
      row("alpha", { state: "done" }),
      row("alpha-later", { after: ["alpha"], hold: true, why: "the user's later list" }),
      row("alpha-bare", { after: ["alpha"], hold: true }),
      row("alpha-free", { after: ["alpha"], why: checkpointWhy("") }),
    ];
    expect(due(rows)).toEqual([]);
  });

  it("with followed, only the rows following that topic", () => {
    const rows = [
      row("alpha", { state: "done" }),
      follow("alpha-more", ["alpha"]),
      follow("delta-more", ["delta"]),
    ];
    expect(due(rows, ["delta"])).toEqual(["alpha-more", "delta-more"]);
    expect(due(rows, ["delta"], { followed: "alpha" })).toEqual(["alpha-more"]);
    expect(due(rows, ["delta"], { followed: "beta" })).toEqual([]);
  });

  it("a row with two after topics is due only once both are done", () => {
    const rows = [
      row("alpha", { state: "done" }),
      row("beta", { state: "running" }),
      follow("both-more", ["alpha", "beta"]),
    ];
    expect(due(rows)).toEqual([]);
    expect(due(rows, [], { followed: "alpha" })).toEqual([]);
    rows[1] = row("beta", { state: "done" });
    expect(due(rows, [], { followed: "alpha" })).toEqual(["both-more"]);
  });
});

describe("dueLine", () => {
  it("names an empty follow-on loudly, and a row with items or no counts plainly (RISA-2333)", () => {
    const r = follow("alpha-more", ["alpha"]);
    expect(dueLine(r)).toBe("checkpoint due: alpha-more (follows alpha)");
    expect(dueLine({ ...r, open: 2, blocked: 0 })).toBe("checkpoint due: alpha-more (follows alpha)");
    expect(dueLine({ ...r, open: 0, blocked: 1 })).toBe("checkpoint due: alpha-more (follows alpha)");
    expect(dueLine({ ...r, open: 0, blocked: 0 })).toMatch(
      /^checkpoint due: alpha-more \(follows alpha\) — NO ITEMS: file the parts it follows up .* into alpha-more before its checkpoint/,
    );
  });
});

const TABLE = (rows) =>
  [
    "| PRD | Flags | After | Hot files | Doc and notes |",
    "| --- | ----- | ----- | --------- | ------------- |",
    ...rows,
  ].join("\n");
const BACKLOG = (rows) =>
  `# Backlog tracker\n\n## PRDs\n\n${TABLE(rows)}\n\n## Items\n\n### B-1 · feature · More alpha\n\n- status: triaged\n- prd: alpha-more\n`;
const ARCHIVE = `# Backlog archive\n\n## PRDs\n\nDone PRDs.\n\n${TABLE(["| `omega` | done | — | — | — |"])}\n\n## Items\n`;
const held = (topic, after, why) =>
  `| \`${topic}\` | hold (2026-11-30: ${why}) | ${after.map((a) => `\`${a}\``).join(", ")} | — | — |`;

/** CMD ARGS's stdout, in a bounded process group of its own; throws on a failure. */
const exec = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {object} */ opts = {}) => {
  const r = runGroup(cmd, args, { encoding: "utf8", ...opts });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.join(" ")}: ${r.error?.message ?? r.signal ?? r.status}\n${r.stderr}`);
  return String(r.stdout);
};

/** A throwaway repo whose registry has ROWS and an archive with `omega`. */
function repo(rows) {
  const dir = testTempDir("checkpoint-due-");
  const git = (...a) => exec("git", ["-C", dir, ...a]);
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, "plans/backlog.md"), BACKLOG(rows));
  writeFileSync(join(dir, "plans/backlog-archive.md"), ARCHIVE);
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return dir;
}
const run = (dir, ...args) =>
  exec(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, BACKLOG_BY: "" },
  });

describe("node checkpoint-due.ts", () => {
  it("prints one line per due row on a fixture registry, archived after topics too", () => {
    const dir = repo([
      "| `alpha` | done | — | — | — |",
      "| `beta` | — | — | — | — |",
      held("alpha-more", ["alpha"], checkpointWhy("follows alpha")),
      held("omega-more", ["omega", "alpha"], checkpointWhy("follows omega")),
      held("beta-more", ["beta"], checkpointWhy("follows beta")),
      held("alpha-later", ["alpha"], "the user's later list"),
    ]);
    expect(run(dir).trim().split("\n")).toEqual([
      "checkpoint due: alpha-more (follows alpha)",
      expect.stringMatching(/^checkpoint due: omega-more \(follows omega, alpha\) — NO ITEMS: /),
    ]);
    expect(run(dir, "--followed", "omega").trim()).toMatch(
      /^checkpoint due: omega-more \(follows omega, alpha\) — NO ITEMS/,
    );
  });

  it("prints nothing when none is due", () => {
    const dir = repo([
      "| `beta` | — | — | — | — |",
      held("beta-more", ["beta"], checkpointWhy("follows beta")),
    ]);
    expect(run(dir)).toBe("");
    expect(run(dir, "--followed", "beta")).toBe("");
  });
});
