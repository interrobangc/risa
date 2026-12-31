// A landing's report (land-report.ts) on values: its parts for a landing by PR, a local one, a forced
// one and one that went without a check. loops/land-to-test.test.mjs reads a real landing's.
import { describe, expect, it } from "vitest";

import { LANDED_AS, reportBody, uncheckedLines } from "./land-report.ts";

const PR = {
  topic: "garden",
  branch: "prd/garden",
  trunk: "main",
  path: "pr",
  subject: "feat(garden): beds (B-1)",
  heading: "# PRD: The garden",
  at: "2026-03-01 10:00",
  url: "https://example.test/pr/7",
  items: [
    { id: "B-1", title: "Beds", status: "ready" },
    { id: "B-2", title: "Paths", status: "triaged" },
    { id: "B-3", title: "Old", status: "landed" },
  ],
  commits: "- beds (`abc`)",
  changed: ["web/beds.ts"],
  tries: ["Open the garden"],
  check: "CI green at unit",
  tier: "",
  landCheck: "",
  forced: false,
  unreviewed: false,
  notes: [],
  verdicts: "",
  next: ["then: risa rm garden"],
};
const HEADINGS = ["What landed", "What changed", "What to try, and where", "What wasn't checked"];
const LAST = ["Follow-ups and still open", "After landing"];
const headings = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
/** The lines under HEADING in TEXT. */
const under = (text, heading) =>
  (text.split(`## ${heading}\n\n`)[1] ?? "").split("\n\n")[0].trimEnd().split("\n");

describe("a landing's report", () => {
  it("by PR: its title, branch, link and parts, each item under its state", () => {
    const text = reportBody(PR);
    expect(text).toMatch(/^# Landed: The garden\n/);
    expect(text).toContain(`landed in \`main\` as \`${LANDED_AS}\` on 2026-03-01 10:00`);
    expect(text).toContain("- Pull request: https://example.test/pr/7");
    expect(headings(text)).toEqual([...HEADINGS, ...LAST]);
    expect(under(text, "What landed")).toEqual(["- B-1 Beds"]);
    expect(under(text, "Follow-ups and still open")).toEqual(["- B-2 Paths"]);
    expect(text).not.toContain("B-3");
    expect(under(text, "After landing")).toEqual(["- then: risa rm garden"]);
  });

  it("a local one has no link; what it went without is named, a repeated line once", () => {
    const note = "landed locally: no PR and no Codex review";
    const text = reportBody({ ...PR, path: "local", url: "", notes: [note, note] });
    expect(text).not.toContain("Pull request");
    expect(under(text, "What wasn't checked").filter((l) => l === `- ${note}`)).toHaveLength(1);
  });

  it("a forced, unreviewed one says both, with the skeptic's verdicts in a part of their own", () => {
    const text = reportBody({ ...PR, forced: true, unreviewed: true, verdicts: "- s1 go: fine\n" });
    const unchecked = under(text, "What wasn't checked");
    expect(unchecked).toContain("- the check was skipped (--force)");
    expect(unchecked).toContain("- merged without a clean Codex verdict (--no-review)");
    expect(headings(text)).toEqual([...HEADINGS, "What the skeptic said", ...LAST]);
    expect(under(text, "What the skeptic said")).toEqual(["- s1 go: fine"]);
  });

  it("a check that wasn't needed is said once, as the one that didn't run", () => {
    const lines = uncheckedLines({ ...PR, check: "none needed (docs)", tier: "tier none, not unit" });
    expect(lines.filter((l) => l.includes("none needed"))).toEqual(["no check ran: none needed (docs)"]);
    expect(lines).toContain("The landing's tier none, not unit.");
  });

  it("with nothing read it still has every part: no title, items, commits or files", () => {
    const text = reportBody({ ...PR, heading: "", items: null, commits: "", changed: [], tries: [] });
    expect(text).toMatch(/^# Landed: garden\n/);
    expect(under(text, "What landed")).toEqual(["- (none marked done)"]);
    expect(under(text, "What changed")).toEqual(["- (none)"]);
    expect(headings(text)).toEqual([...HEADINGS, ...LAST]);
  });

  it("with flakes: the same parts, the lines the landing adds after its merge under the last one", () => {
    // land-after-acts.ts adds a line at the file's end, or landings.ts append does.
    const retry = "- The flakes weren't all filed. Retry: `risa ci file prd/garden --base abc --run 77`";
    const text = `${reportBody({ ...PR, check: "CI green at unit, 1 flake" })}${retry}\n`;
    expect(headings(text)).toEqual([...HEADINGS, ...LAST]);
    expect(under(text, "After landing")).toEqual(["- then: risa rm garden", retry]);
  });

  it("names twenty changed files at most", () => {
    const changed = Array.from({ length: 25 }, (_, i) => `web/f${i}.ts`);
    expect(reportBody({ ...PR, changed }).match(/^ {2}- web\//gm)).toHaveLength(20);
  });
});
