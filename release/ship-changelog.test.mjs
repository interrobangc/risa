// The ship's changelog draft (RISA-1800): its pure parts (release/ship.ts draftPrompt,
// placeDraft), the print run's model (loops/commands/fleet-writer.ts writerLine), and ship and
// check drafting an empty ## Unreleased on a throwaway repo with a bare origin (as
// release/ship.test.mjs builds one), CI faked green. Fictional commits and changelog
// text; the draft is always injected: no Claude run.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MODEL, writerLine } from "../loops/commands/fleet-writer.ts";
import { loadedModules } from "../loops/test-support/loaded-modules.ts";
import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { ACT_ON, OTHER, Refusal, changelogChecks, draftPrompt, placeDraft, ship } from "./ship.ts";

const CHANGELOG =
  "# Changelog\n\nIntro line.\n\n## Unreleased\n\n## v0.3.0\n\n### Other changes\n\n- **Old:** kept (SAM-1).\n";

describe("the changelog's writer", () => {
  it("is loaded by a ship without the fleet brief", () => {
    const at = (/** @type {string} */ f) => fileURLToPath(new URL(`../loops/commands/${f}`, import.meta.url));
    const loaded = loadedModules(fileURLToPath(new URL("./ship.ts", import.meta.url)));
    expect(loaded.has(at("fleet-writer.ts"))).toBe(true);
    expect(loaded.has(at("fleet-brief.ts"))).toBe(false);
  });
});

describe("draftPrompt", () => {
  it("names every commit's subject and body and asks for the act-on subsection first", () => {
    const p = draftPrompt(
      [
        { subject: "feat(widgets)!: drop the frob key (SAM-7)", body: "BREAKING CHANGE: frob is gone." },
        { subject: "fix(widgets): the gizmo counts right (SAM-6)", body: "It counted twice." },
      ],
      "v0.3.0",
    );
    for (const s of [
      "feat(widgets)!: drop the frob key (SAM-7)",
      "BREAKING CHANGE: frob is gone.",
      "fix(widgets): the gizmo counts right (SAM-6)",
      "It counted twice.",
      "v0.3.0",
    ])
      expect(p).toContain(s);
    expect(p.indexOf(ACT_ON)).toBeGreaterThan(-1);
    expect(p.indexOf(ACT_ON)).toBeLessThan(p.indexOf(OTHER));
  });
});

describe("placeDraft", () => {
  const draft = `${ACT_ON}\n\n- **Frob gone:** drop the key (SAM-7).\n\n${OTHER}\n\n- **Gizmo:** counts right (SAM-6).\n`;

  it("puts the draft under an empty Unreleased, every other byte unchanged", () => {
    const out = placeDraft(CHANGELOG, draft);
    const head = "# Changelog\n\nIntro line.\n\n## Unreleased\n\n";
    const rest = "\n\n## v0.3.0\n\n### Other changes\n\n- **Old:** kept (SAM-1).\n";
    expect(out).toBe(`${head}${draft.trim()}${rest}`);
    // An Unreleased last in the file.
    expect(placeDraft("# Changelog\n\n## Unreleased\n", "- **A:** b (SAM-2).")).toBe(
      "# Changelog\n\n## Unreleased\n\n- **A:** b (SAM-2).\n",
    );
  });

  it("drops a preamble line", () => {
    expect(placeDraft(CHANGELOG, `Here is the changelog:\n\n${draft}`)).toBe(placeDraft(CHANGELOG, draft));
  });

  it("refuses a draft with no list line, or with a ## heading", () => {
    expect(() => placeDraft(CHANGELOG, "Here is the changelog:\n\nNothing changed.")).toThrow(Refusal);
    expect(() => placeDraft(CHANGELOG, `## v0.4.0\n\n${draft}`)).toThrow(Refusal);
  });

  it("refuses a filled Unreleased, keeping it as written", () => {
    const filled = CHANGELOG.replace("## Unreleased\n", "## Unreleased\n\n- **Mine:** by hand.\n");
    expect(() => placeDraft(filled, draft)).toThrow(Refusal);
  });
});

describe("writerLine's model", () => {
  it("names the model given after --model, the brief writer's by default", () => {
    const env = { CLAUDE_CONFIG_DIR: testTempDir("ship-changelog-claude-") };
    const after = (/** @type {string[]} */ a) => a[a.indexOf("--model") + 1];
    expect(after(writerLine(env, "opus"))).toBe("opus");
    expect(after(writerLine(env))).toBe(MODEL);
  });
});

describe("ship and check on an empty ## Unreleased", () => {
  const SCRIPT = fileURLToPath(new URL("./ship.ts", import.meta.url));
  const PKG = (/** @type {string} */ v) => `{\n  "name": "sample-tool",\n  "version": "${v}"\n}\n`;
  const EMPTY = "# Changelog\n\n## Unreleased\n\n## v0.2.0\n\n- An older one.\n";
  let root = "",
    repo = "",
    origin = "";
  /** @type {string[]} */
  let out = [];
  /** @type {any} */
  let write;
  const git = (/** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const bare = (/** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", origin, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text);
    git("add", "-A");
    git("commit", "-qm", msg);
  };
  const branchOn = () => bare("for-each-ref", "--format=%(objectname)", "refs/heads/release/v0.2.1");
  const worktrees = () => git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length;
  /** Every commit green; no landing queue. @param {Record<string, any>} [over] */
  const depsOf = (over = {}) =>
    /** @type {any} */ ({
      cwd: () => repo,
      io: () => ({ log: () => {} }),
      tiers: () => ["unit", "full"],
      listRuns: (/** @type {any} */ _io, /** @type {string[]} */ args) => [
        {
          databaseId: 1,
          headSha: args[args.indexOf("--commit") + 1],
          status: "completed",
          conclusion: "success",
          createdAt: "1",
        },
      ],
      requestRun: async () => 0,
      queue: { live: false },
      ...over,
    });

  beforeEach(() => {
    root = testTempDir("ship-changelog-");
    repo = join(root, "repo");
    origin = join(root, "origin.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    git("config", "core.hooksPath", "/dev/null");
    git("remote", "add", "origin", origin);
    commit({ "package.json": PKG("0.2.0"), "CHANGELOG.md": EMPTY }, "chore(release): v0.2.0");
    git("tag", "-a", "v0.2.0", "-m", "v0.2.0");
    commit({ "a.txt": "1\n" }, "feat(widgets): a gizmo (SAM-1)");
    commit({ "a.txt": "2\n" }, "feat(widgets): a frob (SAM-2)");
    git("push", "-q", "origin", "main", "--tags");
    out = [];
    write = process.stdout.write;
    process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
  });
  afterEach(() => {
    process.stdout.write = write;
  });

  it("commits the draft formatted as docs(release) before the release commit", async () => {
    const draft = `${OTHER}\n\n* **Gizmo:** a gizmo (SAM-1).\n* **Frob:** a frob (SAM-2).\n`;
    await ship("0.2.1", depsOf({ draft: () => draft, mdChecks: changelogChecks }));
    const release = branchOn();
    expect(bare("log", "-2", "--format=%s", release)).toBe(
      "chore(release): v0.2.1\ndocs(release): changelog for v0.2.1",
    );
    expect(bare("diff", "--name-only", `${release}~2`, `${release}~1`)).toBe("CHANGELOG.md");
    const drafted = `${OTHER}\n\n- **Gizmo:** a gizmo (SAM-1).\n- **Frob:** a frob (SAM-2).\n`;
    expect(bare("show", `${release}~1:CHANGELOG.md`)).toBe(
      `# Changelog\n\n## Unreleased\n\n${drafted}\n## v0.2.0\n\n- An older one.`,
    );
    expect(bare("show", `${release}:CHANGELOG.md`)).toContain(`## Unreleased\n\n## v0.2.1\n\n${drafted}`);
    const said = out.join("");
    expect(said).toMatch(/^changelog=drafted \(\d+ lines\)$/m);
    // No loops/ in the fixture: both scripts skipped with a line.
    expect(said).toContain("changelog=check skipped: loops/docs-budget.mjs\n");
    expect(said).toContain("changelog=check skipped: loops/checks/docs-headings.ts\n");
  });

  it("keeps a filled ## Unreleased, never drafting", async () => {
    commit(
      { "CHANGELOG.md": EMPTY.replace("## Unreleased\n", "## Unreleased\n\n- By hand.\n") },
      "docs: notes",
    );
    git("push", "-q", "origin", "main");
    let called = 0;
    await ship("0.2.1", depsOf({ draft: () => ++called, mdChecks: () => ++called }));
    expect(called).toBe(0);
    expect(out.join("")).toContain("changelog=kept\n");
    expect(bare("log", "--format=%s", branchOn())).not.toContain("docs(release)");
  });

  it("refuses a failed draft or check, saying to fill it by hand, pushing nothing and leaving no worktree", async () => {
    const good = () => "- **Gizmo:** a gizmo (SAM-1).";
    for (const [over, why] of /** @type {[Record<string, any>, RegExp][]} */ ([
      [
        {
          draft: () => {
            throw new Error("claude exited 1");
          },
        },
        /claude exited 1/,
      ],
      [
        {
          draft: () => {
            throw new Refusal("usage-limited: rerun after 10:00");
          },
        },
        /usage-limited: rerun after 10:00/,
      ],
      [{ draft: () => "Nothing worth noting." }, /no list line[\s\S]*Nothing worth noting/],
      [
        {
          draft: good,
          mdChecks: () => {
            throw new Error("docs-budget over");
          },
        },
        /docs-budget over[\s\S]*\*\*Gizmo:\*\*/,
      ],
    ])) {
      const err = await ship("0.2.1", depsOf({ draft: good, mdChecks: () => {}, ...over })).catch((e) => e);
      expect(err).toBeInstanceOf(Refusal);
      expect(err.message).toMatch(why);
      expect(err.message).toContain("fill ## Unreleased");
      expect(branchOn()).toBe("");
      expect(worktrees()).toBe(1);
    }
  });

  it("throws before any run when deps lack draft", async () => {
    let ran = 0;
    const err = await ship("0.2.1", depsOf({ mdChecks: () => ++ran })).catch((e) => e);
    expect(err).not.toBeInstanceOf(Refusal);
    expect(err.message).toMatch(/fail closed/);
    expect(ran).toBe(0);
    expect(branchOn()).toBe("");
  });

  it("check passes saying it will draft, and refuses a CHANGELOG with no ## Unreleased", () => {
    mkdirSync(join(root, "bin"));
    // gh run list: one green CI run on any commit.
    writeFileSync(
      join(root, "bin", "gh"),
      `#!/usr/bin/env node
const a = process.argv.slice(2);
const sha = a[a.indexOf("--commit") + 1];
console.log(JSON.stringify([{ databaseId: 1, headSha: sha, headBranch: "main", status: "completed",
  conclusion: "success", createdAt: "2026-01-01T00:00:00Z", url: "https://example.test/run/1", workflowName: "CI", attempt: 1 }]));
`,
    );
    chmodSync(join(root, "bin", "gh"), 0o755);
    const hook = () =>
      spawnSync(process.execPath, [SCRIPT, "check", "0.2.1"], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, HOME: join(root, "home") },
      });
    const r = hook();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("changelog=will draft: 2 feat/fix commits since v0.2.0\n");
    commit({ "CHANGELOG.md": "# Changelog\n\n## v0.2.0\n" }, "docs: no heading");
    git("push", "-q", "origin", "main");
    const none = hook();
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("no `## Unreleased` heading");
  });
});
