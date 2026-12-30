// docs-headings.ts: a generic role doc's heading change since the newest v* tag
// needs a CHANGELOG.md line under "## Unreleased" naming the doc and the heading,
// and a HubReader member added or removed one naming HubReader and the member.
// On throwaway git repos in the OS temp dir.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bumpChangelog, bumpPackage } from "../../release/ship.ts";
import {
  LAST_HEADINGS,
  badCitations,
  headingDiff,
  pendingLines,
  unloggedHeadingChanges,
  unpinnedDocs,
  unreleasedLines,
} from "./docs-headings.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, tempDir, removeTemp, testTempDir } from "../test-support/test-temp.mjs";

const tmp = realpathSync(tempDir("docs-headings-"));
afterAll(() => removeTemp(tmp));

const LOOP = "# Loop\n\nIntro.\n\n## Hand-off\n\nh\n\n## Loop rules\n\nr\n";

/** @param {string} dir @param {string[]} args */
const git = (dir, ...args) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
};

/** A repo with loops/docs/loop.md committed, tagged when asked. */
let n = 0;
const repo = (/** @type {{ tag?: boolean }} */ { tag = true } = {}) => {
  const dir = join(tmp, `r${n++}`);
  mkdirSync(join(dir, "loops/docs"), { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  writeFileSync(join(dir, "loops/docs/loop.md"), LOOP);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  if (tag) git(dir, "tag", "v0.1.0");
  return dir;
};
const write = (/** @type {string} */ dir, /** @type {string} */ path, /** @type {string} */ text) =>
  writeFileSync(join(dir, path), text);

describe("unloggedHeadingChanges", () => {
  it("fails a heading rename with no CHANGELOG line, naming the doc and heading", () => {
    const dir = repo();
    write(dir, "loops/docs/loop.md", LOOP.replace("## Hand-off", "## Handing off"));
    write(
      dir,
      "CHANGELOG.md",
      "# Changelog\n\n## Unreleased\n\n- Something else.\n\n## v0.1.0\n\n- loop.md: Handing off\n",
    );
    const out = unloggedHeadingChanges(dir);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(
      /^loops\/docs\/loop\.md: "Hand-off" is gone since v0\.1\.0; .*names loop\.md and "Hand-off"/,
    );
    expect(out[1]).toMatch(/^loops\/docs\/loop\.md: "Handing off" is new since v0\.1\.0/);
  });

  it("passes the rename with a line naming the doc and its headings", () => {
    const dir = repo();
    write(dir, "loops/docs/loop.md", LOOP.replace("## Hand-off", "## Handing off"));
    write(dir, "CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- loop.md: Hand-off is now Handing off.\n");
    expect(unloggedHeadingChanges(dir)).toEqual([]);
  });

  describe("the pending release on its bump commit (RISA-1165)", () => {
    const PKG = (/** @type {string} */ v) => `{\n  "name": "sample-tool",\n  "version": "${v}"\n}\n`;
    /** A repo at v0.1.0 whose loop.md renames Hand-off, CHANGELOG.md's Unreleased holding LINE. */
    const renamed = (/** @type {string} */ line) => {
      const dir = repo();
      write(dir, "package.json", PKG("0.1.0"));
      write(dir, "loops/docs/loop.md", LOOP.replace("## Hand-off", "## Handing off"));
      write(dir, "CHANGELOG.md", `# Changelog\n\n## Unreleased\n\n- ${line}\n\n## v0.1.0\n\n- First.\n`);
      return dir;
    };
    /** As ship's bump does: package.json at 0.2.0, Unreleased become ## v0.2.0, no tag yet. */
    const bump = (/** @type {string} */ dir) => {
      const read = (/** @type {string} */ f) => readFileSync(join(dir, f), "utf8");
      write(dir, "package.json", bumpPackage(read("package.json"), "0.2.0"));
      write(dir, "CHANGELOG.md", bumpChangelog(read("CHANGELOG.md"), "0.2.0"));
    };

    it("passes a documented rename under Unreleased, and after the bump moves its line", () => {
      const dir = renamed("loop.md: Hand-off is now Handing off.");
      expect(unloggedHeadingChanges(dir)).toEqual([]);
      bump(dir);
      expect(unreleasedLines(dir)).toEqual([]);
      expect(pendingLines(dir)).toEqual(["- loop.md: Hand-off is now Handing off."]);
      expect(unloggedHeadingChanges(dir)).toEqual([]);
    });

    it("still fails an undocumented rename after the bump", () => {
      const dir = renamed("Something else.");
      bump(dir);
      expect(unloggedHeadingChanges(dir)).toHaveLength(2);
    });

    it("reads no released section once its tag is reachable", () => {
      const dir = renamed("loop.md: Hand-off is now Handing off.");
      bump(dir);
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "chore(release): v0.2.0");
      git(dir, "tag", "v0.2.0");
      expect(pendingLines(dir)).toEqual([]);
    });
  });

  it("passes any change when there is no tag", () => {
    const dir = repo({ tag: false });
    write(dir, "loops/docs/loop.md", "# Loop\n\n## Other\n\nx\n");
    expect(unloggedHeadingChanges(dir)).toEqual([]);
  });

  it("passes an untouched doc, and fails a new doc's headings", () => {
    const dir = repo();
    expect(unloggedHeadingChanges(dir)).toEqual([]);
    write(dir, "loops/docs/new.md", "# New\n\n## Only\n\nx\n");
    expect(unloggedHeadingChanges(dir)).toEqual([
      expect.stringMatching(/^loops\/docs\/new\.md: "Only" is new since v0\.1\.0/),
    ]);
  });
});

describe("the HubReader interface (RISA-3768)", () => {
  const READER = (/** @type {string} */ extra = "", /** @type {string} */ after = "") =>
    `export interface ClaimRow {\n  id: string;\n}\n\nexport interface HubReader {\n  claims(): Promise<ClaimRow[]>;\n  messages(): Promise<unknown[]>;\n${extra}}\n${after}`;
  /** A repo tagged v1.0.0 with types/hub-read.d.mts holding a two-member HubReader. */
  const readerRepo = (/** @type {{ tag?: boolean }} */ { tag = true } = {}) => {
    const dir = repo({ tag: false });
    mkdirSync(join(dir, "types"), { recursive: true });
    write(dir, "types/hub-read.d.mts", READER());
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "reader");
    if (tag) git(dir, "tag", "v1.0.0");
    return dir;
  };

  it("reports an added member naming HubReader and it, and a line naming both clears it", () => {
    const dir = readerRepo();
    write(dir, "types/hub-read.d.mts", READER("  sends(): Promise<unknown[]>;\n"));
    const out = unloggedHeadingChanges(dir);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/HubReader gained sends\(\) since v1\.0\.0/);
    write(dir, "CHANGELOG.md", "# C\n\n## Unreleased\n\n- sends only.\n");
    expect(unloggedHeadingChanges(dir)).toHaveLength(1);
    write(dir, "CHANGELOG.md", "# C\n\n## Unreleased\n\n- **HubReader gained sends:** fakes add it.\n");
    expect(unloggedHeadingChanges(dir)).toEqual([]);
  });

  it("reports a removed member", () => {
    const dir = readerRepo();
    write(dir, "types/hub-read.d.mts", READER().replace("  messages(): Promise<unknown[]>;\n", ""));
    expect(unloggedHeadingChanges(dir)).toEqual([
      expect.stringMatching(/HubReader lost messages\(\) since v1\.0\.0/),
    ]);
  });

  it("reports nothing for an unchanged interface or an added non-member type", () => {
    const dir = readerRepo();
    expect(unloggedHeadingChanges(dir)).toEqual([]);
    write(dir, "types/hub-read.d.mts", READER("", "\nexport interface Other {\n  extra(): void;\n}\n"));
    expect(unloggedHeadingChanges(dir)).toEqual([]);
  });

  it("reports nothing with no tag, or no reader file at the tag", () => {
    const untagged = readerRepo({ tag: false });
    write(untagged, "types/hub-read.d.mts", READER("  sends(): Promise<unknown[]>;\n"));
    expect(unloggedHeadingChanges(untagged)).toEqual([]);
    const dir = repo();
    mkdirSync(join(dir, "types"), { recursive: true });
    write(dir, "types/hub-read.d.mts", READER("  sends(): Promise<unknown[]>;\n"));
    expect(unloggedHeadingChanges(dir)).toEqual([]);
  });
});

describe("headingDiff", () => {
  it("names a moved section and a new last section; a body edit is no change", () => {
    const moved = "# Loop\n\nIntro.\n\n## Loop rules\n\nr\n\n## Hand-off\n\nh\n";
    expect(headingDiff(LOOP, moved)).toEqual([
      { headings: ["Loop rules"], what: '"Loop rules" moved' },
      { headings: ["Hand-off", "Loop rules"], what: 'the last section is "Hand-off" (was "Loop rules")' },
    ]);
    expect(headingDiff(LOOP, `${LOOP}\nMore rules.\n`)).toEqual([]);
    expect(headingDiff(LOOP, `${LOOP}\n### Detail\n\nd\n`)).toEqual([
      { headings: ["Detail", "Loop rules"], what: 'the last section is "Detail" (was "Loop rules")' },
    ]);
  });

  it("unreleasedLines reads only the lines under ## Unreleased", () => {
    const dir = repo({ tag: false });
    write(dir, "CHANGELOG.md", "# C\n\n## Unreleased\n\n- a\n- b\n\n## v0.1.0\n\n- c\n");
    expect(unreleasedLines(dir)).toEqual(["- a", "- b"]);
  });
});

describe("unpinnedDocs (RISA-1368)", () => {
  /** A docs folder holding FILES. @param {Record<string, string>} files */
  const docsDir = (files) => {
    const dir = join(tmp, `d${n++}`);
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
    return dir;
  };

  it("names a doc with no LAST_HEADINGS entry and where to add it", () => {
    expect(unpinnedDocs(docsDir({ "brand-new.md": "# New\n\n## Only\n" }))).toEqual([
      expect.stringMatching(
        /^loops\/docs\/brand-new\.md: .*LAST_HEADINGS in loops\/checks\/docs-headings\.ts/,
      ),
    ]);
  });

  it("passes a pinned doc ending with its heading, and fails one ending elsewhere", () => {
    expect(LAST_HEADINGS["loop.md"]).toBe("## Loop rules");
    expect(unpinnedDocs(docsDir({ "loop.md": LOOP, "notes.txt": "x" }))).toEqual([]);
    const moved = "# Loop\n\n## Loop rules\n\nr\n\n## Hand-off\n\nh\n";
    expect(unpinnedDocs(docsDir({ "loop.md": moved }))).toEqual([
      expect.stringMatching(/^loops\/docs\/loop\.md must end with "## Loop rules" \(now "## Hand-off"\)/),
    ]);
  });
});

describe("badCitations: planner.md cites only its own headings (RISA-1921)", () => {
  const HEADS = "# Planner\n\n## What to ask\n\nw\n\n## The card\n\nc\n\n";
  /** A docs folder whose planner.md is HEADS then BODY. @param {string} body */
  const planner = (body) => {
    const dir = testTempDir("docs-citations-");
    writeFileSync(join(dir, "planner.md"), `${HEADS}${body}\n`);
    return dir;
  };

  it("passes headings and NOT_HANDBOOK names; names planner.md and an italic non-heading", () => {
    expect(badCitations(planner("See _What to ask_, _The card_ and the plan's _Status_."))).toEqual([]);
    const out = badCitations(planner("Write it in the report's _Notes_."));
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("planner.md");
    expect(out[0]).toContain("Notes");
  });

  it("ignores a citation in a code span or fence, and a bold name", () => {
    expect(
      badCitations(planner("A span `_Notes_` here.\n\n```\n_Notes_\n```\n\nThe **Notes** item.")),
    ).toEqual([]);
  });

  it("finds none in the repo's own loops/docs", () => {
    expect(badCitations(new URL("../docs", import.meta.url).pathname)).toEqual([]);
  });

  it("the script exits 1 printing the line", () => {
    const root = testTempDir("docs-citations-root-");
    copyLoops(root, { roots: ["loops/checks/docs-headings.ts"] });
    mkdirSync(join(root, "loops/docs"), { recursive: true });
    writeFileSync(join(root, "loops/docs/planner.md"), `${HEADS}See _Notes_.\n\n## The plan's shape\n\ns\n`);
    const r = runGroup(process.execPath, [join(root, "loops/checks/docs-headings.ts")], {
      cwd: root,
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(String(r.stdout)).toMatch(/loops\/docs\/planner\.md cites _Notes_/);
  });
});
