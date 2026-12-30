// `pnpm backlog prd`'s rows, holds, listing and moves end to end, against a
// throwaway repo, in this process but for the first refusal, a process of its own. The doctor's findings and the archive: registry-archive.cli.test.mjs.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { removeTemp } from "../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BACKLOG,
  CLI,
  NEW_TABLE,
  OLD_TABLE,
  cliFails as cliChild,
  env,
  git,
  registryRepo,
} from "./test-registry-fixture.mjs";
import { lineWith } from "../loops/test-support/line-with.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("./test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("./test-backlog-inproc.mjs");
/** A command's stdout, run in this process; one that fails throws. */
const cli = async (cwd, ...a) => {
  const r = await runInProc(CLI, a, { cwd, env });
  if (r.status !== 0) throw new Error(`backlog ${a.join(" ")} failed (exit ${r.status}): ${r.err}`);
  return r.out;
};
/** What a command that fails printed, and its exit code. */
const cliFails = async (cwd, ...a) => {
  const r = await runInProc(CLI, a, { cwd, env });
  if (r.status === 0) throw new Error("expected the command to fail");
  return { out: `${r.out}${r.err}`, code: r.status };
};

let root, main, prd, file, order;
beforeAll(() => {
  ({ root, main, prd, file, order } = registryRepo(BACKLOG));
});
afterAll(() => removeTemp(root));

const lastMessage = () => git(main, "log", "-1", "--format=%s%n%b");

describe("backlog prd", () => {
  it("refuses the old prose table, and the rest works as before; there is no migrate", async () => {
    const r = cliChild(prd, "prd", "list");
    expect(r.code).toBe(1);
    expect(r.out).toContain("the PRD table is in the old prose form");
    expect((await cliFails(prd, "prd", "set", "beta", "flags=hold")).out).toContain("old prose form");
    expect((await cliFails(prd, "prd", "migrate")).out).toContain(
      'unknown prd command "migrate" (list, show, add, set, move, archive, sweep)',
    );
    expect(await cli(prd, "list")).toContain("B-1");
  });

  it("reads the registry's table once it is written by hand", () => {
    writeFileSync(join(main, "plans/backlog.md"), file().replace(OLD_TABLE, NEW_TABLE));
    git(main, "commit", "-q", "-am", "chore(backlog): the registry's columns");
    expect(order()).toEqual(["alpha", "beta", "gamma", "fixes-x"]);
    expect(git(prd, "status", "--porcelain")).toBe("");
  });

  it("lists each topic with its worked-out state", async () => {
    const rows = JSON.parse(await cli(prd, "prd", "list", "--json"));
    expect(rows.map((r) => [r.topic, r.state])).toEqual([
      ["alpha", "done"],
      ["beta", "running"],
      ["gamma", "to-write"],
      ["fixes-x", "to-write"],
    ]);
    // open: triaged or in-progress items, for the pick's spent-row rule (RISA-1166).
    expect(rows.map((r) => [r.topic, r.waiting, r.open])).toEqual([
      ["alpha", 0, 0],
      ["beta", 1, 1],
      ["gamma", 1, 1],
      ["fixes-x", 1, 1],
    ]);
    const text = (await cli(prd, "prd", "list")).split("\n");
    expect(text[0]).toMatch(/^PRD\s+STATE\s+FLAGS\s+AFTER\s+WAITING\s+HOT FILES$/);
    expect(text[1]).toMatch(/^beta\s+running\s+—\s+—\s+1\s+—$/);
  });

  it("sets a row in one commit, and standing gives planned with items", async () => {
    expect(await cli(prd, "prd", "set", "fixes-x", "flags=standing", "hot=scripts/loops/,src/x.ts")).toBe(
      "updated fixes-x",
    );
    expect(lastMessage()).toMatch(/^chore\(backlog\): prd set fixes-x: flags=standing, hot=scripts\/loops\//);
    expect(lastMessage()).toMatch(/By: prd\/beta\n\nBacklog-Tool: prd set$/);
    expect(git(main, "show", "--name-only", "--format=", "HEAD")).toBe("plans/backlog.md");
    const fixes = JSON.parse(await cli(prd, "prd", "list", "--json")).find((r) => r.topic === "fixes-x");
    expect(fixes).toMatchObject({
      state: "planned",
      flags: ["standing"],
      hot: ["scripts/loops/", "src/x.ts"],
    });
    expect((await cliFails(prd, "prd", "set", "fixes-x", "flags=paused")).out).toContain(
      "unknown flag paused",
    );
  });

  it("holds and releases with flags+= and flags-=, keeping standing", async () => {
    const flags = async () =>
      JSON.parse(await cli(prd, "prd", "list", "--json")).find((r) => r.topic === "fixes-x").flags;
    await cli(prd, "prd", "set", "fixes-x", "flags+=hold");
    expect(await flags()).toEqual(["standing", "hold"]);
    expect(lastMessage()).toContain("prd set fixes-x: flags+=hold");
    // Holding a held row changes nothing: no commit.
    const head = git(main, "rev-parse", "HEAD");
    await cli(prd, "prd", "set", "fixes-x", "flags+=hold");
    expect(git(main, "rev-parse", "HEAD")).toBe(head);
    await cli(prd, "prd", "set", "fixes-x", "flags-=hold");
    expect(await flags()).toEqual(["standing"]);
  });

  it("holds with a reason and the date, lists it, and clearing the hold clears it", async () => {
    const today = new Date();
    const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const fixes = async () =>
      JSON.parse(await cli(prd, "prd", "list", "--json")).find((r) => r.topic === "fixes-x");
    await cli(prd, "prd", "set", "fixes-x", "flags+=hold", "why=waits on the user's call, see B-3");
    expect(await fixes()).toMatchObject({
      flags: ["standing", "hold"],
      state: "hold",
      held: { date, why: "waits on the user's call, see B-3" },
    });
    expect(file()).toContain(`| \`fixes-x\` | standing, hold (${date}: waits on the user's call, see B-3) |`);
    const text = (await cli(prd, "prd", "list")).split("\n");
    const at = text.findIndex((l) => l.startsWith("fixes-x "));
    expect(text[at]).toMatch(/^fixes-x\s+hold\s+standing,hold\s/);
    expect(text[at + 1]).toEqual(lineWith("hold", date, "waits on the user's call, see B-3"));
    expect((await cliFails(prd, "prd", "set", "beta", "why=nothing")).out).toContain("beta isn't held");
    await cli(prd, "prd", "set", "fixes-x", "flags-=hold");
    expect((await fixes()).flags).toEqual(["standing"]);
    expect((await fixes()).held).toBeUndefined();
    expect(file()).toMatch(/^\| `fixes-x` \| standing \|/m);
    expect(await cli(prd, "prd", "list")).not.toContain("on hold since");
  });

  it("refuses to lift a follow-on's hold while it has no unfinished item (RISA-2333)", async () => {
    const gamma = async () =>
      JSON.parse(await cli(prd, "prd", "list", "--json")).find((r) => r.topic === "gamma");
    await cli(
      prd,
      "prd",
      "set",
      "gamma",
      "flags+=hold",
      "why=follows beta; waits for the user's pick at its checkpoint",
    );
    await cli(prd, "set", "B-2", "status=dropped");
    const r = await cliFails(prd, "prd", "set", "gamma", "flags-=hold");
    expect(r.code).toBe(1);
    expect(r.out).toContain("gamma is a follow-on with no items");
    expect((await gamma()).flags).toEqual(["hold"]);
    // The hold's reason may still be rewritten (a checkpoint's stop) with no items.
    await cli(prd, "prd", "set", "gamma", "why=the user stopped it at its checkpoint");
    await cli(
      prd,
      "prd",
      "set",
      "gamma",
      "flags+=hold",
      "why=follows beta; waits for the user's pick at its checkpoint",
    );
    await cli(prd, "set", "B-2", "status=triaged");
    await cli(prd, "prd", "set", "gamma", "flags-=hold");
    expect((await gamma()).flags).toEqual([]);
  });

  it("closes a held follow-on with no unfinished item with flags=done (RISA-3485)", async () => {
    const head = git(main, "rev-parse", "HEAD");
    const why = "why=follows beta; waits for the user's pick at its checkpoint";
    await cli(prd, "prd", "add", "beta-2", "flags=hold", why);
    try {
      const r = await cliFails(prd, "prd", "set", "beta-2", "flags-=hold");
      expect(r.code).toBe(1);
      expect(r.out).toContain("prd set beta-2 flags=done");
      await cli(prd, "prd", "set", "beta-2", "flags=done");
      const row = JSON.parse(await cli(prd, "prd", "list", "--json")).find((x) => x.topic === "beta-2");
      expect(row).toMatchObject({ state: "done", flags: ["done"] });
      expect(row.held).toBeUndefined();
      expect(await cli(prd, "prd", "archive")).toContain("beta-2");
      expect(order()).not.toContain("beta-2");
    } finally {
      git(main, "reset", "-q", "--hard", head);
    }
  });

  it("adds rows where it's told", async () => {
    await cli(prd, "prd", "add", "delta");
    await cli(
      prd,
      "prd",
      "add",
      "epsilon",
      "--before",
      "gamma",
      "after=beta",
      "flags=hold",
      "notes=waits on the user",
    );
    expect(order()).toEqual(["alpha", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    expect(file()).toContain("| `epsilon` | hold | `beta` | — | waits on the user |");
    expect((await cliFails(prd, "prd", "add", "delta")).out).toContain("already a PRD row");
  });

  // The coordinator's short form (RISA-1969): alpha is done and epsilon held here.
  const list = async (...a) => (await cli(prd, "prd", "list", ...a)).split("\n");
  const topics = (lines) => lines.filter((l) => /^\S/.test(l)).map((l) => l.split(/\s+/)[0]);
  it("lists only the rows neither done nor held with --pending", async () => {
    const pending = await list("--pending");
    expect(pending[0]).toMatch(/^PRD\s+STATE\s+FLAGS\s+AFTER\s+WAITING$/);
    expect(pending.slice(1, -1).map((l) => l.split(/\s+/)[0])).toEqual(["beta", "gamma", "fixes-x", "delta"]);
    expect(pending.join("\n")).not.toContain("scripts/loops/");
    expect(pending.at(-1)).toMatch(/^2 done or held: .*prd list --all lists them$/);
  });

  // A fresh session's read stays small however many topics are done (RISA-1999).
  it("leaves the done rows out but --all and --json, and cuts a long hot-file list to a count", async () => {
    const deflt = await list();
    expect(deflt[0]).toMatch(/^PRD\s+STATE\s+FLAGS\s+AFTER\s+WAITING\s+HOT FILES$/);
    expect(topics(deflt.slice(0, -1))).toEqual(["PRD", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    expect(deflt.at(-1)).toMatch(/^1 done: .*prd list --all lists them$/);
    expect(deflt.join("\n")).toContain("scripts/loops/, src/x.ts");
    expect(topics(await list("--all"))).toEqual([
      "PRD",
      "alpha",
      "beta",
      "epsilon",
      "gamma",
      "fixes-x",
      "delta",
    ]);
    expect(JSON.parse((await list("--json")).join("\n")).map((r) => r.topic)).toContain("alpha");
    const hot = Array.from({ length: 9 }, (_, n) => `src/h${n}.ts`);
    await cli(prd, "prd", "set", "gamma", `hot=${hot.join(",")}`);
    const gamma = (await list()).find((l) => l.startsWith("gamma "));
    expect(gamma).toContain("src/h0.ts");
    expect(gamma).not.toContain("src/h8.ts");
    expect(gamma).toMatch(/\+6 more/);
    expect(await cli(prd, "prd", "show", "gamma")).toContain("src/h8.ts");
    await cli(prd, "prd", "set", "gamma", "hot=—");
  });

  it("prints the start-up reads under a set size with many done topics", async () => {
    const head = git(main, "rev-parse", "HEAD");
    const hot = Array.from({ length: 15 }, (_, n) => `loops/some-long-module-name-${n}.mjs`).join(", ");
    const done = Array.from(
      { length: 80 },
      (_, n) => `| \`old-${n}\` | done | \`alpha\` | ${hot} | [PRD](old-${n}-prd.md) |\n`,
    ).join("");
    writeFileSync(join(main, "plans/backlog.md"), file().replace(/(\| `alpha` \|[^\n]*\n)/, `$1${done}`));
    git(main, "commit", "-q", "-am", "chore(backlog): many done rows");
    try {
      expect(topics(await list("--all"))).toHaveLength(87);
      for (const a of [[], ["--pending"]]) expect((await list(...a)).join("\n").length).toBeLessThan(2000);
    } finally {
      git(main, "reset", "-q", "--hard", head);
    }
  });

  it("adds a generic fix topic standing, a numbered one or given flags as said (RISA-2701)", async () => {
    const head = git(main, "rev-parse", "HEAD");
    const flags = async (topic) => JSON.parse(await cli(prd, "prd", "show", topic, "--json")).flags;
    try {
      for (const [topic, ...pairs] of [
        ["fixes-urgent"],
        ["fixes-perf"],
        ["fixes-ui", "flags+=hold"],
        ["fixes-nit", "flags=hold"],
        ["fixes-bug-10"],
      ])
        await cli(prd, "prd", "add", topic, ...pairs);
      const topics = ["fixes-urgent", "fixes-perf", "fixes-ui", "fixes-nit", "fixes-bug-10"];
      const said = [];
      for (const topic of topics) said.push(await flags(topic));
      expect(said).toEqual([["standing"], ["standing"], ["standing", "hold"], ["hold"], []]);
    } finally {
      git(main, "reset", "-q", "--hard", head);
    }
  });

  it("moves in all four forms", async () => {
    await cli(prd, "prd", "move", "delta", "--first");
    expect(order()).toEqual(["delta", "alpha", "beta", "epsilon", "gamma", "fixes-x"]);
    await cli(prd, "prd", "move", "delta", "--last");
    expect(order()).toEqual(["alpha", "beta", "epsilon", "gamma", "fixes-x", "delta"]);
    await cli(prd, "prd", "move", "delta", "--before", "alpha");
    expect(order()).toEqual(["delta", "alpha", "beta", "epsilon", "gamma", "fixes-x"]);
    expect(await cli(prd, "prd", "move", "delta", "--after", "gamma")).toEqual(lineWith("delta", "gamma"));
    expect(order()).toEqual(["alpha", "beta", "epsilon", "gamma", "delta", "fixes-x"]);
    expect((await cliFails(prd, "prd", "move", "delta")).out).toContain("where to?");
    expect((await cliFails(prd, "prd", "move", "delta", "--first", "--last")).out).toContain("give one of");
  });

  it("leaves the items, the summary and backlog list alone", async () => {
    expect(file()).toContain("| B-3 | bug | triaged | fixes-x |  | A fix |");
    expect((await cli(prd, "list")).split("\n")).toHaveLength(4);
    expect(await cli(main, "doctor")).toBe("backlog ok");
  });
});
