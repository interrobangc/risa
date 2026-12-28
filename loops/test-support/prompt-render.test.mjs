// renderPrompts is hermetic (RISA-1150): the shells get a HOME inside the render's
// temp root, so a case that reads ~/.risa (the inbox case: the machine config's repos
// and the inbox store's clones) renders the same text whatever the caller's HOME
// holds, and only an `env` passed in names a machine path.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { renderPrompts, renderSections } from "./prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "./compile-cache.ts";
import { removeTemp, tempDir } from "./test-temp.mjs";
import { scaledWait } from "./test-limits.mjs";

const IDENT = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

// Every render is a repo of its own, its scripts compiled once for the file.
const compileCache = useCompileCache();

/** @type {string} */
let root;
/** @type {string | undefined} */
let savedHome;
/** @type {string | undefined} */
let savedStore;

beforeEach(() => {
  root = realpathSync(tempDir("prompt-render-test-"));
  savedHome = process.env.HOME;
  savedStore = process.env.RISA_INBOX_STORE;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedStore === undefined) delete process.env.RISA_INBOX_STORE;
  else process.env.RISA_INBOX_STORE = savedStore;
  removeTemp(root);
});

/**
 * A project config like Caretook's: the sample's, with an inbox group naming a
 * store (a bare repo here) that has one project's file.
 * @returns {{ config: string, remote: string }}
 */
function storeProject() {
  const remote = join(root, "store.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  const config = join(root, "risa.json");
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(config, JSON.stringify({ ...sample, inbox: { repo: remote } }, null, 2));
  const seed = { ...IDENT, RISA_INBOX_STORE: join(root, "seed-clones") };
  storeFor(remote, { env: seed }).write("far.md", () => "# Inbox\n", "inbox: start far.md", {
    log: () => {},
  });
  return { config, remote };
}

/**
 * A HOME like a machine with a store: its machine config lists a repo with the inbox
 * group, and its inbox store folder holds that store's clone.
 * @param {string} remote
 * @param {string} config
 */
function storeHome(remote, config) {
  const home = join(root, "store-home");
  mkdirSync(join(home, ".risa"), { recursive: true });
  writeFileSync(
    join(home, ".risa/machine.json"),
    JSON.stringify({ repos: [{ path: join(root, "checkout"), config }] }, null, 2),
  );
  const clones = join(home, ".risa/inbox-store");
  storeFor(remote, { env: { ...IDENT, RISA_INBOX_STORE: clones } }).files({ fetch: true });
  return { home, clones };
}

describe("renderPrompts on a project with an inbox store (RISA-1150)", () => {
  it(
    "renders the inbox case the same with a HOME and a RISA_INBOX_STORE of the caller's that hold a store, and with neither",
    () => {
      const { config, remote } = storeProject();
      const { home, clones } = storeHome(remote, config);
      const empty = join(root, "empty-home");
      mkdirSync(empty);

      process.env.HOME = home;
      process.env.RISA_INBOX_STORE = clones;
      const withStore = renderPrompts(config, { cases: [["inbox"]], compileCache });
      process.env.HOME = empty;
      delete process.env.RISA_INBOX_STORE;
      const withNone = renderPrompts(config, { cases: [["inbox"]], compileCache });

      expect(withStore).toBe(withNone);
      expect(withNone).toMatch(/^===== inbox \(exit 1\)\n/);
      expect(withStore).not.toContain("- `far`");
      expect(withNone).not.toContain(root);
    },
    scaledWait(30_000),
  );

  it(
    "passes an env given to it (RISA_INBOX_STORE) to the shells",
    () => {
      const { config, remote } = storeProject();
      const out = renderPrompts(config, {
        cases: [["inbox"]],
        compileCache,
        env: { ...IDENT, RISA_INBOX_STORE: join(root, "seed-clones") },
      });
      expect(out).toMatch(/^===== inbox \(exit 0\)\n/);
      expect(out).toContain(`one file per project in their inbox store (${remote})`);
      expect(out).toContain("- `far`, no checkout on this machine\n");
    },
    scaledWait(30_000),
  );
});

describe("renders of the sample project", () => {
  const CASES = {
    fixes: ["slice", "fixes-x", "1"],
    plain: ["orchestrator", "T"],
    auto: ["orchestrator", "T", "--auto"],
    tidy: ["tidy"],
    slice: ["slice", "T", "1"],
    bogus: ["slice", "T", "1", "--bogus"],
  };
  /** One project's renders, read by every case. @type {Record<keyof typeof CASES, ReturnType<typeof renderSections>[number]>} */
  let got;
  beforeAll(() => {
    const all = renderSections(SAMPLE_CONFIG, { cases: Object.values(CASES), compileCache });
    got = /** @type {typeof got} */ (Object.fromEntries(Object.keys(CASES).map((k, i) => [k, all[i]])));
  }, scaledWait(30_000));

  it("a slice's commit subjects end with the Build label's id, not one the slice's text mentions (RISA-2644)", () => {
    const prefix = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).backlog.idPrefix;
    expect(got.fixes.text).toContain(`(slice 1, ${prefix}-20)`);
    expect(got.fixes.text).not.toContain(`(slice 1, ${prefix}-10)`);
  });

  it(
    "names the run-through block for --auto only, the kind alone with no flags, and leaves the text as it was (RISA-2879)",
    () => {
      const { plain, auto, tidy } = got;
      expect(plain.sections[0]).toBe("orchestrator");
      expect(auto.sections[0]).toBe("orchestrator");
      expect(auto.sections).toContain("run-through");
      expect(plain.sections).not.toContain("run-through");
      expect(auto.sections).not.toEqual(plain.sections);
      expect(tidy.sections).toEqual(["tidy"]);
      const cases = [CASES.auto, CASES.tidy, CASES.bogus];
      expect([auto, tidy, got.bogus].map((c) => c.text).join("")).toBe(
        renderPrompts(SAMPLE_CONFIG, { cases, compileCache }),
      );
    },
    scaledWait(30_000),
  );

  it("keeps a slice render's stderr out of its text, and returns a case's stderr separately (RISA-2934)", () => {
    const { slice, bogus } = got;
    expect(slice.text).toMatch(/^===== slice T 1 \(exit 0\)\n/);
    expect(slice.text).not.toContain("----- stderr");
    expect(slice.text).not.toContain(slice.stderr.trim() || "\0");
    expect(typeof slice.stderr).toBe("string");
    expect(bogus.text).toMatch(/^===== slice T 1 --bogus \(exit [1-9]\d*\)\n/);
    expect(bogus.stderr).not.toBe("");
    expect(bogus.text).not.toContain(bogus.stderr.trim());
  });
});
