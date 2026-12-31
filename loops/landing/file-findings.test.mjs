// What a landing leaves unfixed (file-findings.ts): which findings are open, in a real git
// repository with the skeptic's folder store, and their filing, against the real backlog command
// where its own refusals matter.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { codeRecordsSince, markLanded, recordVerdict } from "../review/door.ts";
import {
  BACKLOG,
  CLI,
  NEW_TABLE,
  OLD_TABLE,
  cli,
  env,
  git,
  registryRepo,
} from "../../backlog/test-registry-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { fileFindings, openFindings, takesItems } from "./file-findings.ts";
import { reportText } from "./landing-report.ts";

const finding = (level, where, what) => ({ level, where, what });
const review = { id: "s7", verdict: "go", round: 1 };
const small = (n, what, level = "follow-up") => ({
  ...finding(level, `src/a.ts:${n}`, what),
  id: `s7.${n}`,
  review,
});

let prd, main;
beforeAll(() => {
  ({ prd, main } = registryRepo(BACKLOG.replace(OLD_TABLE, NEW_TABLE)));
});

describe("openFindings", () => {
  const commit = (file) => {
    writeFileSync(join(prd, file), file);
    git(prd, "add", file);
    git(prd, "commit", "-q", "-m", file);
    return git(prd, "rev-parse", "HEAD");
  };

  it("are every round's since the last landing, a blocker and a fixed one left out, the same one once", () => {
    const dir = testTempDir("file-findings-");
    const record = (tip, verdict, findings, now) =>
      recordVerdict(dir, { kind: "code", verdict, why: "w", topic: "t", round: 1, tip, findings, now });
    const first = commit("one.txt");
    const fix = commit("two.txt");
    const [hour, name] = [3_600_000, finding("follow-up", "src/a.ts:1", "a long name")];
    record(first, "go", [finding("follow-up", "src/a.ts:9", "landed")], Date.now() - 2 * hour);
    markLanded(dir, "t", Date.now() - hour);
    const one = record(first, "blockers", [
      finding("blocker", "src/a.ts:3", "wrong"),
      name,
      finding("follow-up", "src/a.ts:5", "a stray file"),
      finding("follow-up", "src/a.ts:7", "fixed since"),
    ]).id;
    const two = record(fix, "go", [name, finding("follow-up", "src/a.ts:5", "a stray folder")]).id;
    const at = (tip) =>
      openFindings(codeRecordsSince(dir, "t"), { tip, repo: prd, fixed: [`${one}.4`] }).map((f) => f.id);
    expect(at(fix)).toEqual([`${one}.3`, `${two}.1`, `${two}.2`]);
    // A review of a later tip isn't an earlier one's.
    expect(at(first)).toEqual([`${one}.2`, `${one}.3`]);
  });
});

describe("takesItems (RISA-6291)", () => {
  /** TOPIC's answer, its row flagged so and its plan's parts in STATES at the landed commit. */
  const takes = (topic, flags, ...states) => {
    cli(prd, "prd", "set", topic, `flags=${flags}`);
    const rows = states.map((state, i) => `| ${i + 1} | A part | 1 | ${state} | |`);
    const parts = states.map((_, i) => `## Part ${i + 1}: A part\n`);
    writeFileSync(
      join(prd, `plans/${topic}-plan.md`),
      [
        "# Plan",
        ...parts,
        "## Status\n",
        "| Part | Title | Wave | State | Merge |",
        "| --- | --- | --- | --- | --- |",
        ...rows,
        "",
      ].join("\n"),
    );
    git(prd, "add", ".");
    git(prd, "commit", "-q", "--allow-empty", "-m", "plan");
    return takesItems(topic, { main, tip: git(prd, "rev-parse", "HEAD"), env });
  };

  it("holds for a topic with a part left, not for one that landed whole or is done", () => {
    expect(takes("beta", "builder", "done", "to do")).toBe(true);
    expect(takes("beta", "builder", "landed", "done")).toBe(false);
    expect(takes("beta", "builder,done", "done", "to do")).toBe(false);
    expect(takes("beta", "", "done", "to do")).toBe(false);
  });

  it("holds for a fix topic with no part left: a waiting item opens it again", () => {
    expect(takes("fixes-x", "builder", "done")).toBe(true);
  });
});

describe("fileFindings", () => {
  const real = (args) => runGroup("node", [CLI, ...args], { cwd: prd, env, encoding: "utf8" });
  const items = () => JSON.parse(cli(prd, "list", "--all", "--json"));

  it("go under an open topic, a test to prune as a chore, and one a title would read as an option whole", () => {
    const lines = fileFindings(
      [small(1, "--wide is ignored"), small(2, "Cut the colour case", "test-pruning")],
      { branch: "prd/gamma", topic: "gamma", run: real },
    );
    expect(lines.join("\n")).not.toContain("NOT FILED");
    const filed = items().filter((i) => /--wide|colour case/.test(i.title));
    expect(filed.map((i) => [i.type, i.prd, i.status])).toEqual([
      ["bug", "gamma", "triaged"],
      ["chore", "gamma", "triaged"],
    ]);
  });

  it("go to the inbox with no topic, the note naming the branch and the review; under a done topic the backlog refuses", () => {
    const left = [small(3, "Parser drops trailing commas")];
    expect(fileFindings(left, { branch: "prd/alpha", topic: "alpha", run: real })[0]).toMatch(
      /NOT FILED .*done/,
    );
    const [line] = fileFindings(left, { branch: "prd/alpha", topic: null, run: real });
    expect(line).not.toContain("NOT FILED");
    const item = items().find((i) => /trailing commas/.test(i.title));
    expect(item.prd || "").toBe("");
    const text = cli(prd, "show", item.id);
    for (const word of ["prd/alpha", "s7", "src/a.ts:3"]) expect(text).toContain(word);
  });

  it("of a short review only the likely faults become items, the rest named as on the list (RISA-6229)", () => {
    const run = vi.fn(() => ({ status: 0, stdout: "added B-9\n", stderr: "" }));
    const short = { ...review, rounds: 2 };
    const left = [
      small(1, "likely: the total is off by one"),
      small(2, "two saves in the same second"),
      small(3, "likely: cut this case", "test-pruning"),
    ].map((f) => ({ ...f, review: short }));
    const lines = fileFindings(left, { branch: "hotfix/lamp", topic: null, run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(lines[0]).toContain("added B-9");
    for (const line of lines.slice(1)) expect(line).toContain("no item");
    const text = reportText({
      ...{ topic: "t", tip: "a".repeat(40), attempt: 1 },
      checks: [],
      times: [],
      toFile: left,
      dir: "/d",
    });
    const [items, listed] = text.split("no backlog item");
    expect([items.includes("s7.1"), items.includes("s7.2")]).toEqual([true, false]);
    expect([listed.includes("s7.2"), listed.includes("s7.3")]).toEqual([true, true]);
  });

  it("a look-alike is listed with what it looks like, and a failed one named, the others still filed", () => {
    const run = (args) => {
      if (args.includes("twice"))
        return { status: 3, stdout: "", stderr: "stopped:\n  B-1  triaged  The same\nNote it\n" };
      if (args.includes("broken")) return { status: 1, stdout: "", stderr: "no disk\n" };
      return {
        status: 0,
        stdout: args.includes("later") ? "queued f3: add bug\n" : "added B-9\n",
        stderr: "",
      };
    };
    const left = ["twice", "broken", "later", "fine"].map((what, i) => small(i + 1, what));
    const lines = fileFindings(left, { branch: "hotfix/lamp", topic: null, run });
    expect(lines[0]).toContain("B-1  triaged  The same");
    expect(lines[0]).not.toContain("Note it");
    expect(lines[1]).toContain("NOT FILED (no disk)");
    expect(lines[2]).toContain("queued f3");
    expect(lines[3]).toContain("added B-9");
  });
});
