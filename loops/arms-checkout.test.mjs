// The record of what serve and dev-sync start and print (ddd-command-router-1-3-2 slice 1, US 7):
// written from prd.sh's arms and the bash library's serve_stack and dev_sync before either moved
// to TypeScript, and compared byte for byte from then on (sample-project/arm-checkout-golden.txt).
// The harness, its temp project, stubs and markers are arms-record.ts's. serve's blocks add the
// served file's last line in each checkout; dev-sync runs against a bare origin, and its blocks
// say where the trunk went.
//
// A deliberate change to what one of these commands starts or prints updates this record in the
// same change (`pnpm exec vitest run loops/arms-checkout.test.mjs -u`).
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { withFilesList } from "./arms-checkout.ts";
import { BACKLOG, PRD, SAMPLE, TRUNK, git, gitDir, installed, local, nvmrc, record } from "./arms-record.ts";
import { testTempDir } from "./test-temp.mjs";

const GOLDEN = fileURLToPath(new URL("./sample-project/arm-checkout-golden.txt", import.meta.url));

/** @typedef {import("./arms-record.ts").Project} Project */
/** @typedef {import("./arms-record.ts").Case} Case */

/** The last line of the served file of the checkout at DIR (a path from the repo, "" the main one). */
const served = (/** @type {string} */ rel) => (/** @type {Project} */ f) => {
  const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-served`);
  const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  return `served ${rel || "main"}: ${lines.at(-1) ?? "(none)"} (${lines.length} line${lines.length === 1 ? "" : "s"})\n`;
};
const servedBoth = (/** @type {Project} */ f) =>
  served("")(f) + served(".loops/t")(f) + served(".loops/t-1")(f);

/** A commit on origin's trunk, made from the second clone. */
const remote = (/** @type {Project} */ f, /** @type {string} */ file, /** @type {string} */ msg) => {
  writeFileSync(join(f.other, file), `${file}\n`);
  git(f.other, "add", "-A");
  git(f.other, "commit", "-qm", msg);
  git(f.other, "push", "-q", "origin", TRUNK);
};
const backlogCommit = (/** @type {Project} */ f) =>
  local(f, BACKLOG, "# Backlog\n\n- mine\n", "chore(backlog): mine\n\nBacklog-Tool: ingest");

/** Where the trunk went, said by name: its tip before, origin's tip, or a new commit and its parents. */
const trunkMoved = (/** @type {string} */ before) => (/** @type {Project} */ f) => {
  const now = git(f.repo, "rev-parse", `refs/heads/${TRUNK}`);
  const there = existsSync(join(f.root, "origin.git"))
    ? git(join(f.root, "origin.git"), "rev-parse", TRUNK)
    : "";
  const name = (/** @type {string} */ s) =>
    s === before ? "the trunk before" : s === there ? "origin's tip" : "a new commit";
  if (now === before) return "trunk: unchanged\n";
  if (now === there) return "trunk: moved to origin's tip\n";
  const parents = git(f.repo, "rev-list", "--parents", "-n", "1", now).split(" ").slice(1).map(name);
  return `trunk: moved to a new commit, parents ${parents.join(", ")}; ${git(f.repo, "status", "--porcelain") || "clean"}\n`;
};
/** A dev-sync case's after: the trunk as the setup left it, read before the run. */
const devSyncAfter = () => {
  /** @type {Map<Project, string>} */
  const before = new Map();
  return {
    mark: (/** @type {Project} */ f) => before.set(f, git(f.repo, "rev-parse", `refs/heads/${TRUNK}`)),
    after: (/** @type {Project} */ f) => trunkMoved(before.get(f) ?? "")(f),
  };
};
/** A dev-sync case: setup SET, then the trunk read; its block says where the trunk went. */
const devSync = (
  /** @type {Omit<Case, "setup" | "after" | "origin"> & { set?: (f: Project) => void }} */ c,
) => {
  const d = devSyncAfter();
  const { set, ...rest } = c;
  return /** @type {Case} */ ({
    ...rest,
    origin: true,
    setup: (f) => {
      set?.(f);
      d.mark(f);
    },
    after: d.after,
  });
};

/** @type {Case[]} */
const SERVE = [
  {
    name: "no serve hook",
    args: ["serve"],
    config: (c) => {
      delete c.hooks.serve;
    },
  },
  { name: "a name, from the main checkout", args: ["serve", "t", "--port", "a b"], after: servedBoth },
  { name: "no name, in a topic's worktree", args: ["serve"], at: "wt", after: servedBoth },
  { name: "no name, in a slice's worktree", args: ["serve"], at: "slice", after: servedBoth },
  { name: "no name, in the main checkout", args: ["serve"], after: servedBoth },
  { name: "no name, from a subfolder of a worktree", args: ["serve"], at: ".loops/t/sub", after: servedBoth },
  { name: "an empty name, then a flag", args: ["serve", "", "--dev"], at: "wt", after: servedBoth },
  { name: "a flag first, in a worktree", args: ["serve", "--restart"], at: "wt", after: servedBoth },
  { name: "--stop", args: ["serve", "--stop"], at: "wt", after: servedBoth },
  {
    name: "--stop with migrations trailing",
    args: ["serve", "t", "--stop"],
    env: () => ({ STUB_MIGRATIONS: "behind" }),
    after: servedBoth,
  },
  { name: "--built", args: ["serve", "--built"], at: "wt", after: servedBoth },
  { name: "--dev", args: ["serve", "t", "--dev"], after: servedBoth },
  {
    name: "the last call's kind kept",
    args: ["serve"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-served`), "built 1 2\n"),
    after: servedBoth,
  },
  {
    name: "migrations trailing",
    args: ["serve", "--built"],
    at: "wt",
    env: () => ({ STUB_MIGRATIONS: "behind" }),
    after: servedBoth,
  },
  {
    name: "the hook failing",
    args: ["serve", "t"],
    env: () => ({ STUB_SERVE_EXIT: "4" }),
    after: servedBoth,
  },
  { name: "a name with no worktree", args: ["serve", "nope"], after: servedBoth },
  { name: "an installed copy", args: ["serve"], at: "wt", ...installed, after: servedBoth },
  { name: "an .nvmrc naming a Node not installed", args: ["serve"], at: "wt", setup: nvmrc("19") },
];

/** @type {Case[]} */
const DEV_SYNC = [
  { name: "two names", args: ["dev-sync", "a", "b"] },
  devSync({
    name: "off the trunk",
    args: ["dev-sync"],
    set: (f) => git(f.repo, "checkout", "-q", "-b", "other"),
  }),
  devSync({
    name: "mid-merge",
    args: ["dev-sync"],
    set: (f) => writeFileSync(join(gitDir(f.repo), "MERGE_HEAD"), `${git(f.repo, "rev-parse", "HEAD")}\n`),
  }),
  devSync({
    name: "no origin to fetch",
    args: ["dev-sync"],
    set: (f) => git(f.repo, "remote", "set-url", "origin", join(f.root, "gone.git")),
  }),
  devSync({ name: "up to date", args: ["dev-sync"] }),
  devSync({ name: "a fast-forward", args: ["dev-sync"], set: (f) => remote(f, "b.txt", "feat: remote") }),
  devSync({
    name: "a fast-forward, from a topic's worktree",
    args: ["dev-sync", `${PRD}t`],
    at: "wt",
    set: (f) => remote(f, "b.txt", "feat: remote"),
  }),
  devSync({
    name: "a backlog commit rebased",
    args: ["dev-sync"],
    set: (f) => {
      backlogCommit(f);
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "a commit of the user's merged, a name given",
    args: ["dev-sync", `${PRD}x`],
    set: (f) => {
      local(f, "a.txt", "mine\n");
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "a conflict",
    args: ["dev-sync"],
    set: (f) => {
      local(f, "b.txt", "mine\n");
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "an uncommitted change the update touches",
    args: ["dev-sync"],
    set: (f) => {
      remote(f, "b.txt", "feat: remote");
      writeFileSync(join(f.repo, "b.txt"), "edited\n");
    },
  }),
  devSync({
    name: "an .nvmrc naming a Node not installed",
    args: ["dev-sync"],
    set: (f) => {
      nvmrc("19")(f);
      remote(f, "b.txt", "feat: remote");
    },
  }),
];

describe("the record of serve and dev-sync", () => {
  it("each starts and prints as the record says, through both doors", async () => {
    /** @type {[string, Case][]} */
    const cases = [
      ...SERVE.map((c) => /** @type {[string, Case]} */ (["serve", c])),
      ...DEV_SYNC.map((c) => /** @type {[string, Case]} */ (["dev-sync", c])),
    ];
    const { blocks, differ } = await record(cases);
    expect(differ).toEqual([]);
    await expect(blocks.join("\n")).toMatchFileSnapshot(GOLDEN);
  }, 150_000);
});

describe("the check's file-list folder (RISA-2718)", () => {
  it("is gone after a check that throws", () => {
    const tmp = testTempDir("risa-files-list-");
    /** @type {Record<string, string>} */
    const sub = {};
    expect(() =>
      withFilesList({ TMPDIR: tmp }, sub, () => {
        expect(existsSync(join(sub.RISA_CHECK_FILES_LIST ?? "", ".."))).toBe(true);
        throw new Error("killed");
      }),
    ).toThrow("killed");
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("an unwritable TMPDIR runs the check without the list, saying so", () => {
    const tmp = join(testTempDir("risa-files-list-"), "gone");
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      /** @type {Record<string, string>} */
      const sub = { RISA_CHECK_FILES_LIST: "stale" };
      expect(withFilesList({ TMPDIR: tmp }, sub, () => sub.RISA_CHECK_FILES_LIST ?? "unset")).toBe("unset");
      expect(err).toHaveBeenCalledTimes(1);
    } finally {
      err.mockRestore();
    }
  });
});
