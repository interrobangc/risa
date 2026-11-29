// The GitHub Actions workflow (.github/workflows/ci.yml) against what `risa ci`
// expects of it: the name runs are filtered by, the ref `ci run` pushes (it dispatches
// with no inputs), the trunk's push and PR triggers, every action pinned to a SHA, and
// its concurrency (a main push never cancelled), the verdict it uploads pass or fail
// (write-verdict.mjs), read back as `ci run --wait`
// reads it (ci-runs.mjs's readVerdict).
// A line-based read of the file: the workflow keeps to flow-style lists for this.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { VERDICT_ARTIFACT, VERDICT_FILE, WORKFLOW_NAME } from "./ci-io.mjs";
import { readVerdict, verdictLines } from "./ci-runs.mjs";
import { releasePasses } from "./gate.mjs";
import { MAX_TESTS, buildVerdict } from "./write-verdict.mjs";

const root = new URL("../", import.meta.url);
const workflow = readFileSync(new URL(".github/workflows/ci.yml", root), "utf8");
const tiers = JSON.parse(readFileSync(new URL("risa-tiers.json", root), "utf8"));

/** The lines of a top-level key's block (its own line excluded). */
const block = (/** @type {string} */ text, /** @type {string} */ key, indent = "") => {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l === `${indent}${key}:` || l.startsWith(`${indent}${key}: `));
  if (start < 0) return null;
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() && !l.startsWith(`${indent} `) && !l.trim().startsWith("#")) break;
    out.push(l);
  }
  return out.join("\n");
};

/** A trigger's branch list (`branches: [a, "b"]`). */
const branches = (/** @type {string} */ trigger) => {
  const on = block(workflow, "on") ?? "";
  const m = new RegExp(`^  ${trigger}:\\n    branches: \\[([^\\]]*)\\]`, "m").exec(on);
  return m ? (m[1] ?? "").split(",").map((b) => b.trim().replace(/^["']|["']$/g, "")) : [];
};

describe("the CI workflow", () => {
  it("has the name risa ci filters runs by", () => {
    expect(/^name: (.+)$/m.exec(workflow)?.[1]).toBe(WORKFLOW_NAME);
  });

  it("runs on push to main and on PRs to main", () => {
    expect(branches("push")).toContain("main");
    expect(branches("pull_request")).toContain("main");
  });

  it("runs on the ref ci run pushes", () => {
    expect(branches("push")).toContain(`${tiers.refPrefix}**`);
  });

  it("asks no dispatch inputs: ci run sends none", () => {
    const on = block(workflow, "on") ?? "";
    expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m);
    expect(block(on, "workflow_dispatch", "  ") ?? "").not.toMatch(/inputs:/);
  });

  it("runs pnpm check", () => {
    expect(workflow).toMatch(/^\s+- run: pnpm check$/m);
  });

  it("pins every action to a full commit SHA, its version in a comment", () => {
    const uses = [...workflow.matchAll(/uses: (\S+)(.*)$/gm)];
    expect(uses.length).toBeGreaterThan(0);
    for (const [, ref, rest] of uses) {
      expect(ref).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      expect(rest).toMatch(/^ # v\d+\.\d+\.\d+$/);
    }
  });
});

/**
 * A `${{ }}`-templated value as Actions would render it for one event: the subset of the
 * expression language the concurrency block uses (contexts, string literals, `==`, `!=`,
 * `&&`, `||`, `format`), translated to JS. Anything else throws, so a rewrite of the
 * block outside that subset fails here, not silently.
 */
const render = (/** @type {string} */ value, /** @type {Record<string, string>} */ ctx) =>
  value.replace(/\$\{\{(.*?)\}\}/g, (_, expr) => {
    const token = /'([^']*)'|([A-Za-z_][\w.]*)|(==|!=|&&|\|\||[(),\s])|(.)/g;
    const js = String(expr).replace(token, (_m, str, id, op, bad) => {
      if (str !== undefined) return JSON.stringify(str);
      if (id === "format" || id === "true" || id === "false") return id;
      if (id !== undefined) {
        if (!(id in ctx)) throw new Error(`no context ${id}`);
        return JSON.stringify(ctx[id]);
      }
      if (op === "==" || op === "!=") return `${op}=`;
      if (op !== undefined) return op;
      throw new Error(`unsupported ${bad}`);
    });
    const format = (/** @type {string} */ f, /** @type {unknown[]} */ ...a) =>
      f.replace(/\{(\d+)\}/g, (_m, i) => String(a[Number(i)]));
    return String(new Function("format", `return (${js});`)(format));
  });

describe("the CI workflow's concurrency", () => {
  const conc = block(workflow, "concurrency") ?? "";
  const group = /^ {2}group: (.+)$/m.exec(conc)?.[1] ?? "";
  const cancel = /^ {2}cancel-in-progress: (.+)$/m.exec(conc)?.[1] ?? "";
  const [a, b] = ["a".repeat(40), "b".repeat(40)];
  const event = (/** @type {string} */ ref, /** @type {string} */ sha) => ({
    "github.ref": ref,
    "github.sha": sha,
    "github.event_name": ref.startsWith("refs/pull/") ? "pull_request" : "push",
    "github.workflow": WORKFLOW_NAME,
  });
  const groupOf = (/** @type {string} */ ref, /** @type {string} */ sha) => render(group, event(ref, sha));
  const cancels = (/** @type {string} */ ref, /** @type {string} */ sha) =>
    render(cancel, event(ref, sha)) === "true";

  it("gives each push to main a group of its own, or never cancels a main run", () => {
    const main = "refs/heads/main";
    expect(group).not.toBe("");
    expect(groupOf(main, a) !== groupOf(main, b) || !cancels(main, a)).toBe(true);
  });

  it("cancels a superseded run on a ci/ ref and on a pull request, per ref", () => {
    for (const ref of [`refs/heads/${tiers.refPrefix}unit/slice/x`, "refs/pull/7/merge"]) {
      expect(groupOf(ref, a)).toBe(groupOf(ref, b));
      expect(cancels(ref, a)).toBe(true);
    }
    expect(groupOf("refs/pull/7/merge", a)).not.toBe(groupOf("refs/pull/8/merge", a));
    expect(groupOf(`refs/heads/${tiers.refPrefix}unit/x`, a)).not.toBe(
      groupOf(`refs/heads/${tiers.refPrefix}unit/y`, a),
    );
  });
});

/** The workflow's steps, each its lines (`- ` first). */
const steps = () => {
  const lines = workflow.split("\n");
  /** @type {string[][]} */ const out = [];
  for (const l of lines.slice(lines.indexOf("    steps:") + 1)) {
    if (/^ {6}- /.test(l)) out.push([l]);
    else if (/^ {8}/.test(l) || !l.trim()) out.at(-1)?.push(l);
    else if (!l.trim().startsWith("#")) break;
  }
  return out.map((s) => s.join("\n"));
};
const stepOf = (/** @type {RegExp} */ re) => steps().find((s) => re.test(s)) ?? "";
/** A step's `key: value` line (in its own line or its with/env block). */
const field = (/** @type {string} */ step, /** @type {string} */ key) =>
  new RegExp(`^\\s+(?:- )?${key}: (.+)$`, "m").exec(step)?.[1]?.trim();

describe("the CI workflow's checkout", () => {
  it("fetches the full history and its tags, so docs:headings finds the last v* tag", () => {
    const checkout = stepOf(/uses: actions\/checkout@/);
    expect(checkout).not.toBe("");
    // A shallow checkout has no v* tag reachable from HEAD: the headings check passes vacuously.
    expect(field(checkout, "fetch-depth")).toBe("0");
    expect(field(checkout, "fetch-tags")).not.toBe("false");
  });
});

describe("the CI workflow's verdict", () => {
  const writer = stepOf(/run: node ci\/write-verdict\.mjs/);
  const upload = stepOf(/uses: actions\/upload-artifact@/);

  it("is written and uploaded on success and failure alike", () => {
    expect(writer).not.toBe("");
    expect(upload).not.toBe("");
    expect(field(writer, "if")).toBe("always()");
    expect(field(upload, "if")).toBe("always()");
    const all = steps();
    const check = all.findIndex((s) => /^\s+- run: pnpm check$/m.test(s));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(writer)).toBeGreaterThan(check);
    expect(all.indexOf(upload)).toBeGreaterThan(all.indexOf(writer));
  });

  it("is uploaded under the name ci run --wait downloads, as the file it reads", () => {
    expect(field(upload, "name")).toBe(VERDICT_ARTIFACT);
    expect(field(upload, "path")).toBe(field(writer, "VERDICT_OUT"));
    expect(basename(field(upload, "path") ?? "")).toBe(VERDICT_FILE);
  });

  it("reruns the failed test files once after a failed check, its report handed to the writer", () => {
    const all = steps();
    const check = all.findIndex((s) => /^\s+- run: pnpm check$/m.test(s));
    const rerun = all.findIndex((s) => /pnpm exec vitest run /.test(s));
    expect(rerun).toBeGreaterThan(check);
    expect(all.indexOf(writer)).toBeGreaterThan(rerun);
    const step = all[rerun] ?? "";
    const id = field(all[check] ?? "", "id");
    expect(field(step, "if")).toMatch(/^failure\(\) && /);
    expect(field(step, "if")).toContain(`steps.${id}.outcome == 'failure'`);
    expect(field(step, "continue-on-error")).toBe("true");
    expect(field(step, "RISA_CI_REPORT")).not.toBe(field(all[check] ?? "", "RISA_CI_REPORT"));
    expect(field(writer, "VERDICT_RERUN")).toBe(field(step, "RISA_CI_REPORT"));
  });

  it("hands the writer the check step's outcome and vitest's report", () => {
    const check = stepOf(/^\s+- run: pnpm check$/m);
    expect(field(writer, "CHECK_OUTCOME")).toBe(`\${{ steps.${field(check, "id")}.outcome }}`);
    expect(field(writer, "VERDICT_REPORT")).toBe(field(check, "RISA_CI_REPORT"));
  });
});

describe("a verdict the workflow writes", () => {
  const SHA = "c".repeat(40);
  /** @type {string[]} */ const dirs = [];
  const temp = () => {
    const d = mkdtempSync(join(tmpdir(), "risa-verdict-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** readVerdict against a fake gh whose run left `file` as its artifact. */
  const readBack = (/** @type {string} */ file) => {
    /** @type {string[][]} */ const asked = [];
    const io = /** @type {any} */ ({
      gh: (/** @type {string[]} */ args) => {
        asked.push(args);
        if (args[args.indexOf("--name") + 1] !== VERDICT_ARTIFACT) return { ok: false, out: "" };
        cpSync(file, join(args[args.indexOf("--dir") + 1] ?? "", basename(file)));
        return { ok: true, out: "" };
      },
    });
    return { verdict: readVerdict(io, 7), asked };
  };

  /** The writer run as the workflow runs it, in a throwaway dir. */
  const write = (/** @type {Record<string, string>} */ env) => {
    const dir = temp();
    const out = join(dir, "verdict", VERDICT_FILE);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./write-verdict.mjs", import.meta.url))], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "7",
        VERDICT_REF: "main",
        ...env,
      },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return out;
  };

  it("reads back green when the check passed", () => {
    const { verdict } = readBack(write({ CHECK_OUTCOME: "success" }));
    expect(verdict).toMatchObject({ kind: "green", commit: SHA, runId: "7" });
    expect(verdictLines(verdict)[0]).toMatch(/^verdict: green · \S+ · cccccccc · run 7$/);
  });

  it("reads back a failure naming the failing tests, from vitest's report", () => {
    const dir = temp();
    const report = join(dir, "vitest.json");
    const json = {
      testResults: [
        {
          name: join(dir, "ci", "a.test.mjs"),
          status: "failed",
          assertionResults: [
            { fullName: "a thing works", status: "failed" },
            { fullName: "a thing passes", status: "passed" },
          ],
        },
        { name: join(dir, "ci", "b.test.mjs"), status: "failed", assertionResults: [] },
        { name: join(dir, "ci", "c.test.mjs"), status: "passed", assertionResults: [] },
      ],
    };
    writeFileSync(report, JSON.stringify(json));
    const out = write({ CHECK_OUTCOME: "failure", VERDICT_REPORT: report });
    const { verdict } = readBack(out);
    expect(verdict?.kind).toBe("file");
    expect(verdict?.failed.tests).toHaveLength(1);
    expect(verdict?.failed.tests[0]).toMatchObject({ name: "a thing works" });
    expect(verdict?.failed.files).toHaveLength(2);
    const lines = verdictLines(verdict).join("\n");
    expect(lines).toMatch(/failed jobs: /);
    expect(lines).toMatch(/a\.test\.mjs: a thing works/);
    expect(lines).toMatch(/failed file: .*b\.test\.mjs/);
  });

  it("reads back a failure with no report (a lint or format failure) as file, never green", () => {
    const { verdict } = readBack(write({ CHECK_OUTCOME: "failure", VERDICT_REPORT: "/nonexistent" }));
    expect(verdict?.kind).toBe("file");
    expect(verdict?.failed.tests).toEqual([]);
    expect(verdict?.failed.jobs.length).toBeGreaterThan(0);
  });

  it("reads back infra when the check never ran", () => {
    const { verdict } = readBack(write({ CHECK_OUTCOME: "skipped" }));
    expect(verdict?.kind).toBe("infra");
  });

  it("names the tier of the ci/ ref it ran on", () => {
    const tier = tiers.tiers.at(-1);
    const { verdict } = readBack(
      write({ CHECK_OUTCOME: "success", VERDICT_REF: `${tiers.refPrefix}${tier}/x` }),
    );
    expect(verdict?.tier).toBe(tier);
  });

  it("names at most MAX_TESTS failures, then says there are more", () => {
    const report = {
      testResults: [
        {
          name: "ci/a.test.mjs",
          status: "failed",
          assertionResults: Array.from({ length: MAX_TESTS + 1 }, (_, i) => ({
            fullName: `t${i}`,
            status: "failed",
          })),
        },
      ],
    };
    const v = buildVerdict({
      commit: SHA,
      runId: "1",
      tier: "unit",
      jobs: ["check"],
      outcome: "failure",
      report,
    });
    expect(v.failed.tests).toHaveLength(MAX_TESTS);
    expect(v.failed.truncated).toBe(true);
  });
});

describe("a verdict after the rerun", () => {
  const SHA = "d".repeat(40);
  const A = "ci/a.test.mjs";
  const B = "ci/b.test.mjs";
  /** A vitest report of one file per entry, each `[file, { name: status }]`. */
  const report = (/** @type {[string, Record<string, string>, string?][]} */ files) => ({
    testResults: files.map(([name, tests, status]) => ({
      name,
      status: status ?? (Object.values(tests).includes("failed") ? "failed" : "passed"),
      assertionResults: Object.entries(tests).map(([fullName, s]) => ({ fullName, status: s })),
    })),
  });
  const first = report([
    [A, { "a one": "failed", "a two": "passed" }],
    [B, { "b one": "failed" }],
  ]);
  const verdict = (/** @type {any} */ o) =>
    buildVerdict({
      commit: SHA,
      runId: "9",
      tier: "unit",
      jobs: ["check"],
      outcome: "failure",
      report: first,
      ...o,
    });

  /** @type {string[]} */ const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("is a flake when every failed test passed on the rerun, read back and through the release gate", () => {
    const dir = mkdtempSync(join(tmpdir(), "risa-verdict-"));
    dirs.push(dir);
    const [firstFile, rerunFile] = [join(dir, "vitest.json"), join(dir, "vitest-rerun.json")];
    writeFileSync(firstFile, JSON.stringify(first));
    writeFileSync(
      rerunFile,
      JSON.stringify(
        report([
          [A, { "a one": "passed" }],
          [B, { "b one": "passed" }],
        ]),
      ),
    );
    const out = join(dir, "verdict", VERDICT_FILE);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./write-verdict.mjs", import.meta.url))], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "9",
        VERDICT_REF: "main",
        CHECK_OUTCOME: "failure",
        VERDICT_REPORT: firstFile,
        VERDICT_RERUN: rerunFile,
      },
    });
    expect(r.status).toBe(0);
    const io = /** @type {any} */ ({
      gh: (/** @type {string[]} */ args) => {
        cpSync(out, join(args[args.indexOf("--dir") + 1] ?? "", VERDICT_FILE));
        return { ok: true, out: "" };
      },
    });
    const v = readVerdict(io, 9);
    expect(v?.kind).toBe("flake");
    const job = v?.failed.jobs[0];
    expect(v?.flaky).toEqual([
      { job, file: A, name: "a one", brake: false },
      { job, file: B, name: "b one", brake: false },
    ]);
    expect(v?.failed.files).toEqual([A, B]);
    expect(v?.failed.tests.map((/** @type {{ name: string }} */ t) => t.name)).toEqual(["a one", "b one"]);
    expect(v?.afterRerun).toEqual({ files: [], tests: [] });
    const lines = verdictLines(v).join("\n");
    expect(lines).toMatch(/^verdict: flake · /);
    expect(lines).toContain(`flaky: ${A}: a one`);
    expect(lines).toContain(`flaky: ${B}: b one`);
    expect(releasePasses(v, v?.tier, SHA)).toEqual({ pass: true, why: "flake" });
  });

  it("is file when a test still fails on the rerun, afterRerun naming it alone", () => {
    const v = verdict({
      rerun: report([
        [A, { "a one": "passed" }],
        [B, { "b one": "failed" }],
      ]),
    });
    expect(v.kind).toBe("file");
    expect(v.flaky).toEqual([]);
    expect(v.failed.tests).toHaveLength(2);
    expect(v.afterRerun).toEqual({ files: [B], tests: [{ job: "check", file: B, name: "b one" }] });
  });

  it("is file when a failed test is missing from the rerun's report", () => {
    const v = verdict({ rerun: report([[A, { "a one": "passed" }]]) });
    expect(v.kind).toBe("file");
    expect(v.afterRerun).toEqual({ files: [], tests: [] });
  });

  it("is file when a failed file names no failed test, even if its tests pass on the rerun", () => {
    const unnamed = report([
      [A, { "a one": "failed" }],
      [B, { "b one": "passed" }, "failed"],
    ]);
    const rerun = report([
      [A, { "a one": "passed" }],
      [B, { "b one": "passed" }],
    ]);
    expect(verdict({ report: unnamed, rerun }).kind).toBe("file");
  });

  it("is file when the report names no failed test, with or without a rerun report", () => {
    for (const rerun of [undefined, report([[A, { "a one": "passed" }]])]) {
      const v = verdict({ report: undefined, rerun });
      expect(v.kind).toBe("file");
      expect(v.flaky).toEqual([]);
      expect(v.failed.unnamedJobs).toEqual(["check"]);
    }
    expect(verdict({ report: undefined }).afterRerun).toBeNull();
  });

  it("keeps afterRerun null with no rerun report, and a green run ignores one", () => {
    expect(verdict({}).afterRerun).toBeNull();
    const green = verdict({ outcome: "success", rerun: report([[A, { "a one": "failed" }]]) });
    expect(green.kind).toBe("green");
    expect(green.afterRerun).toBeNull();
    expect(green.flaky).toEqual([]);
    expect(green.failed.tests).toEqual([]);
  });
});

describe("a verdict's quarantine", () => {
  const SHA = "e".repeat(40);
  const A = "ci/a.test.mjs";
  const B = "ci/b.test.mjs";
  const list = `# known flakes\n${A}\ta suite one\tB-7\n${B}\tb one\tB-8\n`;
  const report = {
    testResults: [
      {
        name: A,
        status: "passed",
        assertionResults: [
          { fullName: "a suite one", status: "skipped" },
          { fullName: "a suite two", status: "passed" },
        ],
      },
    ],
  };
  const verdict = (/** @type {any} */ o) =>
    buildVerdict({
      commit: SHA,
      runId: "3",
      tier: "unit",
      jobs: ["check"],
      outcome: "success",
      report,
      ...o,
    });

  /** @type {string[]} */ const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("lists every entry, and gives a listed test the setup skipped its status", () => {
    const v = verdict({ quarantine: list });
    expect(v.quarantineList).toEqual([
      { file: A, name: "a suite one", item: "B-7" },
      { file: B, name: "b one", item: "B-8" },
    ]);
    expect(v.quarantined).toEqual([{ file: A, name: "a suite one", status: "skipped" }]);
  });

  it("keeps both empty with no list", () => {
    for (const quarantine of [undefined, null]) {
      const v = verdict({ quarantine });
      expect(v.quarantineList).toEqual([]);
      expect(v.quarantined).toEqual([]);
    }
  });

  it("reads the checkout's list by risa.json's paths.quarantine, read back and printed", () => {
    const dir = mkdtempSync(join(tmpdir(), "risa-verdict-"));
    dirs.push(dir);
    const own = JSON.parse(readFileSync(new URL("risa.json", root), "utf8"));
    writeFileSync(join(dir, "risa.json"), JSON.stringify(own));
    const listFile = join(dir, own.paths.quarantine);
    mkdirSync(dirname(listFile), { recursive: true });
    writeFileSync(listFile, `${A}\ta suite one\tRISA-7\n`);
    const reportFile = join(dir, "vitest.json");
    writeFileSync(reportFile, JSON.stringify(report));
    const out = join(dir, "verdict", VERDICT_FILE);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./write-verdict.mjs", import.meta.url))], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "3",
        VERDICT_REF: "main",
        CHECK_OUTCOME: "success",
        VERDICT_REPORT: reportFile,
      },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const io = /** @type {any} */ ({
      gh: (/** @type {string[]} */ args) => {
        cpSync(out, join(args[args.indexOf("--dir") + 1] ?? "", VERDICT_FILE));
        return { ok: true, out: "" };
      },
    });
    const v = readVerdict(io, 3);
    expect(v?.quarantineList).toEqual([{ file: A, name: "a suite one", item: "RISA-7" }]);
    expect(v?.quarantined).toEqual([{ file: A, name: "a suite one", status: "skipped" }]);
    expect(verdictLines(v)).toContain(`  quarantined (skipped): ${A}: a suite one`);
  });

  it("leaves both empty when the checkout's list file is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "risa-verdict-"));
    dirs.push(dir);
    writeFileSync(join(dir, "risa.json"), readFileSync(new URL("risa.json", root), "utf8"));
    const out = join(dir, "verdict.json");
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./write-verdict.mjs", import.meta.url))], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "3",
        CHECK_OUTCOME: "success",
      },
    });
    expect(r.status).toBe(0);
    const v = JSON.parse(readFileSync(out, "utf8"));
    expect(v.quarantineList).toEqual([]);
    expect(v.quarantined).toEqual([]);
  });
});
