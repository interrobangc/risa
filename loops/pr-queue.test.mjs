// landing/pr.sh on a queued project (landing-queue-2, RISA-1584): where the landing queue is
// live (RISA_LAND_QUEUE_FILE, the queue's test seam) it opens the PR on a branch dev
// has moved past, with one line that the queue's head syncs it; not live, it refuses
// as before. The throwaway repo is test-support/land-fixture.mjs's (RISA_PR_THROWAWAY: dev is never
// pushed), with a `gh` that logs what landing/pr.sh asks of it; no GitHub.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, git, commit, branch, queueFile, useLandRepo } from "./test-support/land-fixture.mjs";
import { runGroup } from "./test-support/test-temp.mjs";

useLandRepo({ queue: true });
// No PR is open; a create logs its call to $GH_LOG.
const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo "" ;;
  "pr create") echo "$1 $2" >> "$GH_LOG"; echo https://example.test/pr/8 ;;
  "pr comment") ;;
  "run list") echo "[]" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  chmodSync(join(root, "bin", "gh"), 0o755);
});

const ghLog = () => join(root, "gh.log");
const read = () => (existsSync(ghLog()) ? readFileSync(ghLog(), "utf8") : "");
const pr = (env, ...args) =>
  runGroup("bash", ["loops/landing/pr.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_PR_THROWAWAY: "1",
      GH_LOG: ghLog(),
      RISA_PR_RETRY_SLEEP: "0",
      // A topic's row (land-fixture's stub answers a standing one by default).
      PRD_ROW: JSON.stringify({ flags: [] }),
      ...env,
    },
  });
const onOrigin = (ref) => git("ls-remote", "origin", `refs/heads/${ref}`).split(/\s+/)[0];
/** The branch, then dev moved past it in the file they share (not Markdown). */
const drifted = () => {
  branch({ "web/a.ts": "2" });
  commit({ "web/a.ts": "changed" }, "dev work");
  git("push", "-q", "origin", "dev");
};

describe("landing/pr.sh with the landing queue", () => {
  it("live: opens the PR on the unsynced branch, says the queue's head syncs it, exits zero", () => {
    drifted();
    expect(queueFile).toBeTruthy();
    const r = pr({}, "throwaway-x");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      "origin/dev has moved since prd/throwaway-x last synced: the landing queue's head syncs it before its gate",
    );
    expect(r.stdout).toContain("opened https://example.test/pr/8");
    expect(onOrigin("prd/throwaway-x")).toBe(git("rev-parse", "prd/throwaway-x"));
    expect(read()).toBe("pr create\n");
    // The branch is untouched: no sync of its own.
    expect(git("rev-list", "--count", "prd/throwaway-x..origin/dev")).toBe("1");
  });

  it("not live: refuses with the drift message, and pushes nothing", () => {
    drifted();
    const r = pr({ RISA_LAND_QUEUE_FILE: "" }, "throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(
      /origin\/dev has moved since prd\/throwaway-x last synced: run `pnpm prd sync` in \S+, then `pnpm prd pr` again: the CI gate tests the synced tip/,
    );
    expect(r.stderr).not.toContain("and the check");
    expect(r.stdout).not.toMatch(/landing queue/);
    expect(onOrigin("prd/throwaway-x")).toBe("");
    expect(read()).toBe("");
  });

  it("live, a synced branch: no queue line", () => {
    branch({ "web/b.ts": "2" });
    const r = pr({}, "throwaway-x");
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/landing queue/);
    expect(r.stdout).toContain("opened https://example.test/pr/8");
  });
});
