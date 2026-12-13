// The backlog session's receiver rule (self-healing, prompts/backlog.md): a report
// (prd report, report.mjs) is matched with `backlog similar`, noted on an open item,
// reopened on a finished one (`backlog reopen`), else added and triaged. In a project
// other than Risa a Risa fault goes up with `report --risa`, filed nothing; in Risa's
// own repo (tool.self) it is filed locally. Rendered (prompts/prompt-render.ts) on the sample
// project and on a copy of its config that sets tool.self, in a temp dir. The watch
// (self-healing-2): a report's `[signal <key>]` tag is kept word for word, and a finished
// item a tagged report matches is reopened only when its commit is in the named release.
// In Risa's own repo a report from another project also adds it to the item's notify.
// The coordinator's and the tender's copies of the rule (prompts/coordinator.md,
// prompts/tender.md) carry the same signal rules word for word.
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderPrompts, renderSections } from "./prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

/** The `- **Reports**` line of a rendered backlog prompt. */
const reportsLine = (/** @type {string} */ out) =>
  out.split("\n").find((l) => l.startsWith("- **Reports**")) ?? "";

/** The line that files a report in a rendered prompt: the backlog's and the coordinator's
 * `- **Reports**`, the tender's `- **Filing a report**`. */
const filingLine = (/** @type {string} */ out) =>
  out.split("\n").find((l) => l.startsWith("- **Reports**") || l.startsWith("- **Filing a report**")) ?? "";

const COPIES = [["coordinator"], ["tender"]];

/** @type {string} */ let root;
/** @type {string} */ let sampleOut;
/** @type {string} */ let selfOut;
/** @type {Record<string, string>} */ const copiesOut = {};

beforeAll(() => {
  root = realpathSync(tempDir("backlog-report-prompt-"));
  sampleOut = renderPrompts(SAMPLE_CONFIG, { cases: [["backlog"]] });
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const selfConfig = join(root, "risa.json");
  writeFileSync(selfConfig, JSON.stringify({ ...sample, tool: { ...sample.tool, self: true } }, null, 2));
  selfOut = renderPrompts(selfConfig, { cases: [["backlog"]] });
  for (const [where, config] of [
    ["sample", SAMPLE_CONFIG],
    ["self", selfConfig],
  ]) {
    const out = renderPrompts(config, { cases: COPIES });
    for (const part of out.split(/^(?====== )/m)) {
      const kind = part.match(/^===== (\w+) \(exit 0\)\n/)?.[1];
      if (kind) copiesOut[`${kind} ${where}`] = part;
    }
  }
}, 60_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the backlog prompt's receiver rule", () => {
  it("in a project other than Risa: similar, reopen, and a Risa fault forwarded with --risa", () => {
    expect(sampleOut).toMatch(/^===== backlog \(exit 0\)\n/);
    const line = reportsLine(sampleOut);
    expect(line).toContain("`Report (<kind>) from <session> in <project>`");
    expect(line).toContain("`risa backlog similar <what>`");
    expect(line).toContain("`risa backlog note <id>");
    expect(line).toContain("`risa backlog reopen <id> --why");
    expect(line).toContain("--prd <fix topic> --status triaged");
    expect(line).toContain('`risa report "<what>" --risa');
    expect(line).toContain("filed nothing here; your own Risa faults go up the same way");
    expect(line).toContain("`--upstream` report is already in the user's digest");
    expect(line).not.toContain("_Fix topics_");
  });

  it("in Risa's own repo (tool.self): a Risa fault is filed locally, into the urgency fix topics", () => {
    expect(selfOut).toMatch(/^===== backlog \(exit 0\)\n/);
    const line = reportsLine(selfOut);
    expect(line).toContain("a fault in Risa itself is filed here like any other");
    expect(line).toContain("never `--risa`");
    expect(line).not.toContain('report "<what>" --risa');
    expect(line).toContain("`risa backlog similar <what>`");
    expect(line).toContain("`risa backlog reopen <id> --why");
    expect(line).toContain('(_Fix topics_ in `risa doc backlog "Fix topics"`)');
  });

  it.each([
    ["in a project other than Risa", () => sampleOut],
    ["in Risa's own repo (tool.self)", () => selfOut],
  ])("%s: a tagged match reopens only when its commit is in the named release, else a note", (_, out) => {
    const line = reportsLine(out());
    expect(line).toContain(
      "on a report tagged `[signal <key>]` only when the item's commit is in the release its evidence names",
    );
    expect(line).toContain("`git merge-base --is-ancestor <commit> v<version>`");
    expect(line).toContain("else it gets a note: the fix hasn't reached that machine yet");
  });

  it.each([
    ["in a project other than Risa", () => sampleOut],
    ["in Risa's own repo (tool.self)", () => selfOut],
  ])("%s: the signal tag is kept in the title, the note and the reopen's why", (_, out) => {
    expect(reportsLine(out())).toContain(
      "Keep a report's `[signal <key>]` tag word for word in a new item's title and its note, in the note on a matched open item and in the reopen's `--why`",
    );
  });

  it("adds the reporting project to the item's notify only in Risa's own repo", () => {
    const notify = "`risa backlog set <id> notify+=<project>` on the item it notes, reopens or adds";
    expect(reportsLine(selfOut)).toContain(notify);
    expect(reportsLine(sampleOut)).not.toContain("notify+=");
  });

  it("keeps the tag in a --risa forward's what only where it forwards (not in Risa's own repo)", () => {
    expect(reportsLine(sampleOut)).toContain("and in the what of a `--risa` forward.");
    expect(reportsLine(selfOut)).not.toContain("`--risa` forward");
  });
});

describe("the coordinator's and the tender's copies of the rule", () => {
  const SIGNAL_KEEP =
    "Keep a report's `[signal <key>]` tag word for word in a new item's title and its note, in the note on a matched open item and in the reopen's `--why`";
  const cases = COPIES.flatMap(([kind]) => [
    [kind, "in a project other than Risa", "sample"],
    [kind, "in Risa's own repo (tool.self)", "self"],
  ]);

  it.each(cases)("%s, %s: keeps the signal tag and reopens on a shipped release only", (kind, _, where) => {
    const line = filingLine(copiesOut[`${kind} ${where}`] ?? "");
    expect(line).toContain("`risa backlog similar <what>`");
    expect(line).toContain(SIGNAL_KEEP);
    expect(line).toContain(
      "on a report tagged `[signal <key>]` only when the item's commit is in the release its evidence names",
    );
    expect(line).toContain("`git merge-base --is-ancestor <commit> v<version>`");
    expect(line).toContain("else it gets a note: the fix hasn't reached that machine yet");
    if (where === "sample") expect(line).toContain("and in the what of a `--risa` forward.");
    else expect(line).not.toContain("`--risa` forward");
  });

  it.each(cases)("%s, %s: the same signal rules as the backlog prompt, word for word", (kind, _, where) => {
    const line = filingLine(copiesOut[`${kind} ${where}`] ?? "");
    const backlog = reportsLine(where === "sample" ? sampleOut : selfOut);
    // From the match to the upstream sentence; the tender's line goes on with its own rules.
    const end = "file it the same.";
    const tail = (/** @type {string} */ l) =>
      l.slice(l.indexOf("match it with"), l.indexOf(end) + end.length);
    expect(tail(line)).toBe(tail(backlog));
  });
});

// The auto memory line's node starts (RISA-3624): a `node` on PATH that logs each call
// and answers `memory notice` itself, else runs the real one.
describe("the backlog prompt's memory notice", () => {
  /** A render with RISA_CONFIG set on the sample config plus EXTRA: its sections and node calls. */
  const render = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ extra) => {
    const bin = join(root, name);
    mkdirSync(bin);
    const log = join(bin, "calls");
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\necho "$*" >>"${log}"\ncase "$*" in *"memory notice") echo "auto memory: stub"; exit 0 ;; esac\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
    const config = join(bin, "risa.json");
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), ...extra }));
    const [r] = renderSections(config, {
      cases: [["backlog"]],
      env: childEnv({ RISA_CONFIG: config, PATH: `${bin}:${process.env.PATH}` }),
    });
    return { sections: r?.sections, calls: readFileSync(log, "utf8") };
  };

  it("starts no node for it with no store, and no `config.mjs where` with RISA_CONFIG set", () => {
    const { sections, calls } = render("no-store", {});
    expect(calls).not.toMatch(/config\.mjs where/);
    expect(calls).not.toContain("memory notice");
    expect(sections).not.toContain("memory-notice");
  });

  it("still renders the line when the project has a store", () => {
    const { sections, calls } = render("store", { inbox: { repo: join(root, "no-store.git") } });
    expect(calls).not.toMatch(/config\.mjs where/);
    expect(sections).toContain("memory-notice");
  });
});
