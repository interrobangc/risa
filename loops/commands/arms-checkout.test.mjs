// What serve and dev-sync start and do (ddd-command-router-1-3-2 slice 1, US 7), each case through
// both doors (bin/risa and the front door, `node loops/commands/cli.ts`), which must print the same. The harness, its temp
// project, stubs and markers are test-support/arms-record.ts's. Each case checks what it did, as data: the exit
// code; serve's hook start (its arguments, run from the main checkout), the migrationsBehind hook's
// (the checkout it was asked about) and the served file each checkout holds after (the kind of
// each line); dev-sync's trunk after (unchanged, moved to origin's tip, or a new commit and its
// parents). Every start is told the main checkout (RISA_MAIN), with CDPATH unset and PATH as
// given. No output is compared as text.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { withFilesList } from "./arms-checkout.ts";
import {
  BACKLOG,
  PRD,
  SAMPLE,
  TRUNK,
  git,
  gitDir,
  installed,
  local,
  nvmrc,
  runs,
} from "../test-support/arms-record.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** @typedef {import("../test-support/arms-record.ts").Project} Project */
/** @typedef {import("../test-support/arms-record.ts").Case} Case */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/**
 * What a case does: its exit code; serve's hook arguments; the checkout the migrationsBehind hook
 * was asked about (from <root>/repo); the kinds of each checkout's served lines (main, .loops/t,
 * .loops/t-1; none: no file); dev-sync's trunk after; variables every start was given.
 * @typedef {{ code: number, serve?: string[], behind?: string, served?: Record<string, string[]>, trunk?: unknown, env?: Record<string, string> }} Want
 * @typedef {Case & { want: Want }} CheckoutCase
 */

/** The served file of each checkout, as the kinds of its lines (dev, built), the empty ones left out. */
const servedAll = (/** @type {Project} */ f) => {
  /** @type {Record<string, string[]>} */
  const got = {};
  for (const rel of ["", ".loops/t", ".loops/t-1"]) {
    const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-served`);
    const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    if (lines.length) got[rel || "main"] = lines.map((l) => l.split(" ")[0]);
  }
  return JSON.stringify(got);
};

/** A commit on origin's trunk, made from the second clone. */
const remote = (/** @type {Project} */ f, /** @type {string} */ file, /** @type {string} */ msg) => {
  writeFileSync(join(f.other, file), `${file}\n`);
  git(f.other, "add", "-A");
  git(f.other, "commit", "-qm", msg);
  git(f.other, "push", "-q", "origin", TRUNK);
};
const backlogCommit = (/** @type {Project} */ f) =>
  local(f, BACKLOG, "# Backlog\n\n- mine\n", "chore(backlog): mine\n\nBacklog-Tool: ingest");

/**
 * Where the trunk went, from its tip BEFORE: unchanged, origin (origin's tip), or a new commit's
 * parents (before, origin, other) and the main checkout's status.
 */
const trunkMoved = (/** @type {string} */ before) => (/** @type {Project} */ f) => {
  const now = git(f.repo, "rev-parse", `refs/heads/${TRUNK}`);
  const there = existsSync(join(f.root, "origin.git"))
    ? git(join(f.root, "origin.git"), "rev-parse", TRUNK)
    : "";
  const name = (/** @type {string} */ s) => (s === before ? "before" : s === there ? "origin" : "other");
  if (now === before) return JSON.stringify("unchanged");
  if (now === there) return JSON.stringify("origin");
  const parents = git(f.repo, "rev-list", "--parents", "-n", "1", now).split(" ").slice(1).map(name);
  return JSON.stringify({ parents, status: git(f.repo, "status", "--porcelain") });
};
/** A dev-sync case: setup SET, then the trunk read; its after says where the trunk went. */
const devSync = (
  /** @type {Omit<CheckoutCase, "setup" | "after" | "origin"> & { set?: (f: Project) => void }} */ c,
) => {
  /** @type {Map<Project, string>} */
  const before = new Map();
  const { set, ...rest } = c;
  return /** @type {CheckoutCase} */ ({
    ...rest,
    origin: true,
    setup: (f) => {
      set?.(f);
      before.set(f, git(f.repo, "rev-parse", `refs/heads/${TRUNK}`));
    },
    after: (f) => trunkMoved(before.get(f) ?? "")(f),
  });
};

const T = { ".loops/t": ["dev"] };

/** @type {CheckoutCase[]} */
const SERVE = [
  {
    name: "no serve hook",
    want: { code: 0 },
    args: ["serve"],
    config: (c) => {
      delete c.hooks.serve;
    },
  },
  {
    name: "a name, from the main checkout",
    want: { code: 0, serve: ["t", "--port", "a b"], behind: ".loops/t", served: T },
    args: ["serve", "t", "--port", "a b"],
  },
  {
    name: "no name, in a topic's worktree",
    want: { code: 0, serve: ["t"], behind: ".loops/t", served: T },
    args: ["serve"],
    at: "wt",
  },
  {
    name: "no name, in a slice's worktree",
    want: { code: 0, serve: ["t-1"], behind: ".loops/t-1", served: { ".loops/t-1": ["dev"] } },
    args: ["serve"],
    at: "slice",
  },
  {
    name: "no name, in the main checkout",
    want: { code: 0, serve: [], behind: "", served: { main: ["dev"] } },
    args: ["serve"],
  },
  {
    name: "no name, from a subfolder of a worktree",
    want: { code: 0, serve: ["t"], behind: ".loops/t", served: T },
    args: ["serve"],
    at: ".loops/t/sub",
  },
  {
    name: "an empty name, then a flag",
    want: { code: 0, serve: ["t", "--dev"], behind: ".loops/t", served: T },
    args: ["serve", "", "--dev"],
    at: "wt",
  },
  {
    name: "a flag first, in a worktree",
    want: { code: 0, serve: ["t", "--restart"], behind: ".loops/t", served: T },
    args: ["serve", "--restart"],
    at: "wt",
  },
  {
    name: "--stop",
    want: { code: 0, serve: ["t", "--stop"], served: {} },
    args: ["serve", "--stop"],
    at: "wt",
  },
  {
    name: "--stop with migrations trailing",
    want: { code: 0, serve: ["t", "--stop"], served: {} },
    args: ["serve", "t", "--stop"],
    env: () => ({ STUB_MIGRATIONS: "behind" }),
  },
  {
    name: "--built",
    want: { code: 0, serve: ["t", "--built"], behind: ".loops/t", served: { ".loops/t": ["built"] } },
    args: ["serve", "--built"],
    at: "wt",
  },
  {
    name: "--dev",
    want: { code: 0, serve: ["t", "--dev"], behind: ".loops/t", served: T },
    args: ["serve", "t", "--dev"],
  },
  {
    name: "the last call's kind kept",
    want: { code: 0, serve: ["t"], behind: ".loops/t", served: { ".loops/t": ["built", "built"] } },
    args: ["serve"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-served`), "built 1 2\n"),
  },
  {
    name: "migrations trailing",
    want: { code: 1, behind: ".loops/t", served: {} },
    args: ["serve", "--built"],
    at: "wt",
    env: () => ({ STUB_MIGRATIONS: "behind" }),
  },
  {
    name: "the hook failing",
    want: { code: 4, serve: ["t"], behind: ".loops/t", served: {} },
    args: ["serve", "t"],
    env: () => ({ STUB_SERVE_EXIT: "4" }),
  },
  {
    name: "a name with no worktree",
    want: { code: 0, serve: ["nope"], behind: ".loops/nope", served: {} },
    args: ["serve", "nope"],
  },
  {
    name: "an installed copy",
    want: {
      code: 0,
      serve: ["t"],
      behind: ".loops/t",
      served: T,
      env: { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" },
    },
    args: ["serve"],
    at: "wt",
    ...installed,
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: { code: 0, serve: ["t"], behind: ".loops/t" },
    args: ["serve"],
    at: "wt",
    setup: nvmrc("19"),
  },
].map((c) => (c.want.served ? { ...c, after: servedAll } : c));

const FROM_ORIGIN = { code: 0, trunk: "origin" };

/** @type {CheckoutCase[]} */
const DEV_SYNC = [
  { name: "two names", want: { code: 1 }, args: ["dev-sync", "a", "b"] },
  devSync({
    name: "off the trunk",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => git(f.repo, "checkout", "-q", "-b", "other"),
  }),
  devSync({
    name: "mid-merge",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => writeFileSync(join(gitDir(f.repo), "MERGE_HEAD"), `${git(f.repo, "rev-parse", "HEAD")}\n`),
  }),
  devSync({
    name: "no origin to fetch",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => git(f.repo, "remote", "set-url", "origin", join(f.root, "gone.git")),
  }),
  devSync({ name: "up to date", want: { code: 0, trunk: "unchanged" }, args: ["dev-sync"] }),
  devSync({
    name: "a fast-forward",
    want: FROM_ORIGIN,
    args: ["dev-sync"],
    set: (f) => remote(f, "b.txt", "feat: remote"),
  }),
  devSync({
    name: "a fast-forward, from a topic's worktree",
    want: FROM_ORIGIN,
    args: ["dev-sync", `${PRD}t`],
    at: "wt",
    set: (f) => remote(f, "b.txt", "feat: remote"),
  }),
  devSync({
    name: "a backlog commit rebased",
    want: { code: 0, trunk: { parents: ["origin"], status: "" } },
    args: ["dev-sync"],
    set: (f) => {
      backlogCommit(f);
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "a commit of the user's merged, a name given",
    want: { code: 0, trunk: { parents: ["before", "origin"], status: "" } },
    args: ["dev-sync", `${PRD}x`],
    set: (f) => {
      local(f, "a.txt", "mine\n");
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "a conflict",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => {
      local(f, "b.txt", "mine\n");
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "an uncommitted change the update touches",
    want: { code: 1, trunk: "unchanged" },
    args: ["dev-sync"],
    set: (f) => {
      remote(f, "b.txt", "feat: remote");
      writeFileSync(join(f.repo, "b.txt"), "edited\n");
    },
  }),
  devSync({
    name: "an .nvmrc naming a Node not installed",
    want: FROM_ORIGIN,
    args: ["dev-sync"],
    set: (f) => {
      nvmrc("19")(f);
      remote(f, "b.txt", "feat: remote");
    },
  }),
];

/** A path under <root>/repo as a want names it ("" the repo itself). */
const inRepo = (/** @type {string} */ p) => p.replace(/^<root>\/repo\/?/, "");

/** Checks one run SEEN of case C against its want. */
function check(/** @type {CheckoutCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const at = `${c.name}: `;
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  const all = [...seen.started, ...seen.logged];
  expect(
    all.map((s) => s.file),
    `${at}the hooks started`,
  ).toEqual([
    ...(w.serve ? ["tools/serve.sh"] : []),
    ...(w.behind !== undefined ? ["tools/migrations.sh"] : []),
  ]);
  if (w.serve) expect(seen.started[0].args, `${at}serve's arguments`).toEqual(w.serve);
  if (w.behind !== undefined)
    expect(
      seen.logged.map((s) => s.args.map(inRepo)),
      `${at}behind`,
    ).toEqual([[w.behind]]);
  const env = { RISA_MAIN: "<root>/repo", ...w.env };
  for (const s of all) {
    expect([s.pwd, s.cdpath, s.first], `${at}${s.file}: folder, CDPATH, PATH`).toEqual([
      "<root>/repo",
      false,
      "",
    ]);
    for (const [k, v] of Object.entries(env)) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
  }
  if (w.served) expect(JSON.parse(seen.after), `${at}served`).toEqual(w.served);
  if (w.trunk) expect(JSON.parse(seen.after), `${at}the trunk`).toEqual(w.trunk);
}

describe("what serve and dev-sync start and do", () => {
  it("each case does what it should, the same through both doors", async () => {
    const cases = [...SERVE, ...DEV_SYNC];
    const { seen, differ } = await runs(
      cases.map((c, i) => /** @type {[string, Case]} */ ([i < SERVE.length ? "serve" : "dev-sync", c])),
    );
    expect(differ).toEqual([]);
    cases.forEach((c, i) => check(c, seen[i]));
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
