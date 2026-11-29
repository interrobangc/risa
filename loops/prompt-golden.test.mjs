// Every prompt kind and flag (prompt.sh and its parts in prompts/) against a
// golden file, so a change to the prompt scripts can't change a byte of what they
// print unseen. Rendered (prompt-render.mjs) on the sample project (sample-project/,
// its golden beside its config), whose names differ from this repo's wherever the
// prompts read them from the config. A project's own golden (paths.promptGolden) is
// the project-data check's line (project-check.mjs), not a case here. After a
// deliberate prompt change, regenerate the sample's with
// `pnpm exec vitest run --project tooling:unit loops/prompt-golden.test.mjs -u`, the
// project's with `node loops/project-check.mjs --write-golden`, and review
// their diffs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { renderPrompts } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";

const SAMPLE_GOLDEN = new URL("./sample-project/prompt-golden.txt", import.meta.url).pathname;

describe("the prompts, byte for byte, for every kind and flag", () => {
  // It renders every prompt kind and flag, past the default timeout on a loaded machine.
  it("on the sample project, in its own names", async () => {
    const out = renderPrompts(SAMPLE_CONFIG);
    await expect(out).toMatchFileSnapshot(SAMPLE_GOLDEN);
    // Its commands, paths, role docs (by the doc command), trunk and ids, and none of this repo's.
    for (const name of [
      "`risa start",
      "`risa backlog list`",
      "`make check`",
      "`make test-tools`",
      "`make log",
      "GUIDE.md is already",
      "work/plans/T-plan.md",
      "work/inbox.md on origin/main",
      "`risa doc orchestrator`",
      "`risa doc planner`",
      '`risa doc orchestrator "Models"`',
      "into its file, handbook/roles/hotfix.md.",
      "handbook/taste.md",
      "handbook/ and GUIDE.md",
      "`web/.env`",
      "SAM-<n>",
      "dangling sample Docker",
      "`backlog (sample)`",
      "folder, `main-<n>`)",
    ])
      expect(out, name).toContain(name);
    for (const name of ["pnpm", "docs/agents/", "AGENTS.md is", "B-<n>", "plans/inbox.md", "on dev"])
      expect(out, name).not.toContain(name);
  }, 60_000);
});

describe("the inbox prompt rendered for a project with an inbox store (RISA-1133)", () => {
  // The rendered repo is a copy of loops/ with no backlog/: the store CLI is the install's.
  it("succeeds and names the store CLI by its path in Risa's install", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "prompt-golden-inbox-")));
    try {
      const remote = join(root, "store.git");
      execFileSync("git", ["init", "-q", "--bare", remote]);
      const config = join(root, "risa.json");
      const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      writeFileSync(config, JSON.stringify({ ...sample, inbox: { repo: remote } }, null, 2));
      const env = {
        RISA_INBOX_STORE: join(root, "clones"),
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      };
      storeFor(remote, { env }).write("far.md", () => "# Inbox\n", "inbox: start far.md", { log: () => {} });
      const out = renderPrompts(config, { cases: [["inbox"]], env });
      expect(out).toMatch(/^===== inbox \(exit 0\)\n/);
      expect(out).toContain(`one file per project in their inbox store (${remote})`);
      expect(out).toContain("- `far`, no checkout on this machine\n");
      expect(out).toContain("`node <risa>/backlog/inbox-store.mjs add --project <name>");
      expect(out).not.toContain("<root>/main/backlog");
      expect(existsSync(new URL("../backlog/inbox-store.mjs", import.meta.url))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
