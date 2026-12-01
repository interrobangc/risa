// The backlog session's receiver rule (self-healing, prompts/backlog.sh): a report
// (prd report, report.mjs) is matched with `backlog similar`, noted on an open item,
// reopened on a finished one (`backlog reopen`), else added and triaged. In a project
// other than Risa a Risa fault goes up with `report --risa`, filed nothing; in Risa's
// own repo (tool.self) it is filed locally. Rendered (prompt-render.mjs) on the sample
// project and on a copy of its config that sets tool.self, in a temp dir.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderPrompts } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";

/** The `- **Reports**` line of a rendered backlog prompt. */
const reportsLine = (/** @type {string} */ out) =>
  out.split("\n").find((l) => l.startsWith("- **Reports**")) ?? "";

/** @type {string} */ let root;
/** @type {string} */ let sampleOut;
/** @type {string} */ let selfOut;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "backlog-report-prompt-")));
  sampleOut = renderPrompts(SAMPLE_CONFIG, { cases: [["backlog"]] });
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const selfConfig = join(root, "risa.json");
  writeFileSync(selfConfig, JSON.stringify({ ...sample, tool: { ...sample.tool, self: true } }, null, 2));
  selfOut = renderPrompts(selfConfig, { cases: [["backlog"]] });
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
    expect(line).toContain("(_Fix topics_ in `risa doc backlog`)");
  });
});
