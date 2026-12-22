// `backlog prd list` against a plan store, end to end.
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { storeFor } from "../loops/store/private-store-write.ts";
import { CLI, env, git, run } from "./test-registry-fixture.mjs";

// RISA-1250: with `inbox.planning` the list reads the store's last fetched copy; only a
// list with no clone yet, or `--fetch` (the dispatcher's tick), fetches it.
describe("backlog prd list with a plan store", () => {
  const STORE_BACKLOG = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`alpha\` | done | — | — | shipped |
| \`beta\` | — | \`omega\` | \`src/b/\` | its plan is in the store |
| \`gamma\` | — | — | — | to write |
| \`delta\` | — | — | — | has a worktree |
| \`fixes-y\` | standing, hold (2026-11-01: waits on the user) | — | — | standing fixes |

## Items

### B-1 · bug · Something in beta

- status: triaged
- prd: beta

### B-2 · feature · A gamma thing

- status: in-progress
- prd: gamma
`;
  const STORE_ARCHIVE = `# Backlog archive

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`omega\` | done | — | — | long done |

## Items
`;
  let base, project, storeRemote, trace, runEnv;
  const elsewhere = () => storeFor(storeRemote, { env: { RISA_INBOX_STORE: join(base, "clones-other") } });
  const list = (...a) => {
    rmSync(trace, { force: true });
    return JSON.parse(run("node", [CLI, "prd", "list", "--json", ...a], { cwd: project, env: runEnv }));
  };
  /** The store fetches (and remote probes) the last list made, from its git trace. */
  const fetches = () =>
    readFileSync(trace, "utf8")
      .split("\n")
      .filter((l) => /built-in: git (fetch|ls-remote)\b/.test(l)).length;
  const states = (rows) => rows.map((r) => [r.topic, r.state, r.waiting, r.open]);
  const BEFORE = [
    ["alpha", "done", 0, 0],
    ["beta", "planned", 1, 1],
    ["gamma", "to-write", 0, 1],
    ["delta", "running", 0, 0],
    ["fixes-y", "hold", 0, 0],
  ];

  beforeAll(() => {
    base = realpathSync(tempDir("registry-store-test-"));
    storeRemote = join(base, "store.git");
    project = join(base, "sample");
    trace = join(base, "git-trace.txt");
    run("git", ["init", "-q", "--bare", storeRemote]);
    run("git", ["init", "-q", "-b", "dev", project]);
    git(project, "config", "user.email", "test@example.com");
    git(project, "config", "user.name", "Test");
    git(project, "config", "commit.gpgsign", "false");
    git(project, "config", "core.hooksPath", "/dev/null");
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(project, "risa.json"),
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: storeRemote, planning: true } }),
    );
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "init");
    git(project, "worktree", "add", "-q", "-b", "prd/delta", join(base, "prd-delta"));
    elsewhere().writeFiles(
      ["sample/backlog.md", "sample/backlog-archive.md", "sample/beta-plan.md"],
      () => ({
        "sample/backlog.md": STORE_BACKLOG,
        "sample/backlog-archive.md": STORE_ARCHIVE,
        "sample/beta-plan.md": "# Plan: beta\n",
      }),
      "seed",
      { log: () => {} },
    );
    runEnv = {
      ...env,
      RISA_CONFIG: join(project, "risa.json"),
      RISA_INBOX_STORE: join(base, "clones"),
      RISA_MACHINE_CONFIG: join(base, "machine.json"),
      BACKLOG_PICKUP: "off",
      GIT_TRACE: trace,
    };
  });
  afterAll(() => removeTemp(base));

  it("fetches once with no clone yet, then reads the fetched copy with no fetch", () => {
    const first = list();
    expect(fetches()).toBe(1);
    expect(states(first)).toEqual(BEFORE);
    // The archived omega meets beta's After; the hold keeps its reason.
    expect(first.find((r) => r.topic === "beta")).toMatchObject({ after: [], hot: ["src/b/"] });
    expect(first.find((r) => r.topic === "fixes-y")).toMatchObject({
      flags: ["standing", "hold"],
      held: { date: "2026-11-01", why: "waits on the user" },
    });

    // Another machine plans gamma: a plain list still reads the last fetched copy, with no fetch.
    elsewhere().writeFiles(["sample/gamma-plan.md"], () => ({ "sample/gamma-plan.md": "# Plan\n" }), "plan", {
      log: () => {},
    });
    expect(list()).toEqual(first);
    expect(fetches()).toBe(0);

    // A store that can't be reached changes nothing for it.
    renameSync(storeRemote, `${storeRemote}.away`);
    expect(list()).toEqual(first);
    expect(fetches()).toBe(0);
    renameSync(`${storeRemote}.away`, storeRemote);

    // --fetch (the dispatcher's tick) fetches first and sees the new plan.
    const fetched = list("--fetch");
    expect(fetches()).toBe(1);
    expect(fetched.find((r) => r.topic === "gamma").state).toBe("planned");
    expect(list().find((r) => r.topic === "gamma").state).toBe("planned");
    expect(fetches()).toBe(0);
  });
});
