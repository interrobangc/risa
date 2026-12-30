// The GitHub Actions workflow (.github/workflows/ci.yml) against what `risa ci`
// expects of it: the name runs are filtered by, the ref `ci run` pushes (it dispatches
// with no inputs), the trunk's push and PR triggers (none from a prd/ or hotfix/ PR),
// every action pinned to a SHA, and its concurrency (a main push never cancelled), its
// jobs (prior, which carries a ci/ verdict for the same tree and skips the rest; static,
// the test shards, one count in the matrix, --shard and VERDICT_SHARDS, verdict), the verdict it uploads pass or fail
// (write-verdict.mjs, joining the shards' reports), read back as `ci run --wait`
// reads it (ci-runs.mjs's readVerdict).
// A line-based read of the file: the workflow keeps to flow-style lists for this.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hermeticEnv } from "../loops/test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VERDICT_ARTIFACT, VERDICT_FILE, WORKFLOW_NAME } from "./ci-io.mjs";
import { readVerdict, verdictLines } from "./ci-runs.mjs";
import { releasePasses } from "./gate.mjs";
import { staticDone } from "./ci-gate.mjs";
import { MAX_TESTS, buildVerdict, writeVerdict } from "./write-verdict.mjs";
import { STATIC_SCRIPTS } from "../loops/checks/static-all.ts";

const root = new URL("../", import.meta.url);
const workflow = readFileSync(new URL(".github/workflows/ci.yml", root), "utf8");
const tiers = JSON.parse(readFileSync(new URL("risa-tiers.json", root), "utf8"));
const scripts = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).scripts;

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
 * expression language the concurrency block and the jobs' `if`s use (contexts, string
 * literals, `==`, `!=`, `!`, `&&`, `||`, `format`, `startsWith`, `always`, `cancelled`), translated to JS. Anything else throws, so a rewrite of the
 * block outside that subset fails here, not silently.
 */
const render = (/** @type {string} */ value, /** @type {Record<string, string>} */ ctx) =>
  value.replace(/\$\{\{(.*?)\}\}/g, (_, expr) => {
    const token = /'([^']*)'|([A-Za-z_][\w.]*)|(==|!=|&&|\|\||[!(),\s])|(.)/g;
    const js = String(expr).replace(token, (_m, str, id, op, bad) => {
      if (str !== undefined) return JSON.stringify(str);
      if (["format", "startsWith", "always", "cancelled", "true", "false"].includes(id)) return id;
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
    const startsWith = (/** @type {string} */ a, /** @type {string} */ b) =>
      a.toLowerCase().startsWith(b.toLowerCase());
    const always = () => true;
    const cancelled = () => false;
    return String(
      new Function("format", "startsWith", "always", "cancelled", `return (${js});`)(
        format,
        startsWith,
        always,
        cancelled,
      ),
    );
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

/** A job's block (its own line excluded), or "". */
const job = (/** @type {string} */ name) => block(block(workflow, "jobs") ?? "", name, "  ") ?? "";
/** A job's steps, each its lines (`- ` first). */
const steps = (/** @type {string} */ name) => {
  const lines = job(name).split("\n");
  /** @type {string[][]} */ const out = [];
  for (const l of lines.slice(lines.indexOf("    steps:") + 1)) {
    if (/^ {6}- /.test(l)) out.push([l]);
    else if (/^ {8}/.test(l) || !l.trim()) out.at(-1)?.push(l);
    else if (!l.trim().startsWith("#")) break;
  }
  return out.map((s) => s.join("\n"));
};
const stepOf = (/** @type {string} */ name, /** @type {RegExp} */ re) =>
  steps(name).find((s) => re.test(s)) ?? "";
/** A step's or job's `key: value` line (in its own line or its with/env block). */
const field = (/** @type {string} */ step, /** @type {string} */ key) =>
  new RegExp(`^\\s+(?:- )?${key}: (.+)$`, "m").exec(step)?.[1]?.trim();
/** A job's own `key: value` line. */
const jobField = (/** @type {string} */ name, /** @type {string} */ key) =>
  new RegExp(`^ {4}${key}: (.+)$`, "m").exec(job(name))?.[1]?.trim();
/** A `run:` step's command: its one line, or its `|` block's lines, unindented. */
const runOf = (/** @type {string} */ step) => {
  const one = field(step, "run") ?? "";
  if (one !== "|") return one;
  const lines = step.split("\n");
  const at = lines.findIndex((l) => /^\s+(?:- )?run: \|$/.test(l));
  const body = [];
  for (const l of lines.slice(at + 1)) {
    if (!/^ {10}/.test(l)) break;
    body.push(l.slice(10));
  }
  return body.join("\n");
};
/** The shard step's vitest command, without the log's pipe. */
const vitestOf = (/** @type {string} */ step) =>
  (
    runOf(step)
      .split("\n")
      .find((l) => l.startsWith("pnpm exec vitest run ")) ?? ""
  ).split(" 2>&1")[0] ?? "";

/** The test job's shard count, read once from its matrix (`shard: [1, …, n]`, n the count). */
const SHARDS = (() => {
  const list = /^ {8}shard: \[([^\]]*)\]$/m.exec(job("test"))?.[1] ?? "";
  const shards = list.split(",").map((n) => Number(n.trim()));
  return shards.every((n, i) => n === i + 1) ? shards.length : NaN;
})();

describe("the CI workflow's jobs", () => {
  it("are prior, static, test and verdict", () => {
    const names = [...(block(workflow, "jobs") ?? "").matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]);
    expect(names).toEqual(["prior", "static", "test", "verdict"]);
  });

  it("runs pnpm check's scripts but its tests in the static job", () => {
    const parts = String(scripts.check).split(" && ");
    expect(parts).toContain("pnpm test");
    const without = parts.filter((p) => p !== "pnpm test").join(" && ");
    expect(steps("static").some((s) => s.includes(`(${without}) 2>&1 | tee "$log"`))).toBe(true);
    expect(steps("static").some((s) => /vitest|pnpm test/.test(s))).toBe(false);
  });

  // One script is the static rules: the slice check's static step, pnpm check and CI's
  // static job all run it, so a rule CI fails on is never missing from the slice check.
  it("runs one static script on the slice check, pnpm check and the static job", () => {
    const risa = JSON.parse(readFileSync(new URL("risa.json", root), "utf8"));
    expect(risa.commands.staticCheck).toBe("pnpm static");
    expect(String(scripts.check).split(" && ")).toContain("pnpm static");
    expect(steps("static").some((s) => /\bpnpm static\)/.test(s))).toBe(true);
    expect(scripts.static).toBe("node loops/checks/static-all.ts");
    const parts = STATIC_SCRIPTS.map((s) => s.script);
    for (const rule of [
      "docs:headings",
      "lines:check",
      "modules:check",
      "rules:check",
      "typecheck",
      "contexts",
      "format:check",
      "lint",
    ])
      expect(parts).toContain(rule);
    for (const rule of parts) expect(scripts[rule]).toBeTruthy();
  });

  it("runs pnpm test's projects in a matrix of 1 to the shard count, never stopping the others", () => {
    expect(SHARDS).toBeGreaterThan(1);
    expect(job("test")).toMatch(/^ {6}fail-fast: false$/m);
    const step = stepOf("test", /--shard=/);
    expect(vitestOf(step)).toMatch(/^pnpm exec vitest run .*--shard=\$\{\{ matrix\.shard \}\}\/(\d+)$/);
    expect(Number(/\/(\d+)$/.exec(vitestOf(step))?.[1])).toBe(SHARDS);
    for (const project of String(scripts.test).match(/--project \S+/g) ?? [])
      expect(vitestOf(step)).toContain(project);
    expect(field(step, "RISA_CI_REPORT")).toContain("${{ matrix.shard }}");
  });

  it("gives the shards' Vitest the runner's cores less one, never the lease's slot count", () => {
    const all = steps("test");
    const set = all.findIndex((s) => /RISA_TEST_WORKERS=/.test(s));
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(all.findIndex((s) => /--shard=/.test(s)));
    expect(runOf(all[set] ?? "")).toContain('>> "$GITHUB_ENV"');
    expect(job("test")).not.toMatch(/^\s+RISA_CHECK_SLOTS:|RISA_CHECK_SLOTS=/m);
  });

  it("gives the shards' tests one compile cache under the runner's temp dir, which the tests' setup keeps (RISA-3997)", () => {
    const all = steps("test");
    const set = all.findIndex((s) => /NODE_COMPILE_CACHE=/.test(s));
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(all.findIndex((s) => /--shard=/.test(s)));
    const run = runOf(all[set] ?? "");
    const value = (/** @type {string} */ name) =>
      new RegExp(`${name}=(\\S+) >> "\\$GITHUB_ENV"`).exec(run)?.[1];
    expect(value("NODE_COMPILE_CACHE")).toMatch(/^\$RUNNER_TEMP\//);
    expect(value("RISA_TEST_COMPILE_CACHE")).toBe(value("NODE_COMPILE_CACHE"));
    const cache = "/runner/temp/node-compile-cache";
    const env = hermeticEnv({ ...process.env, RISA_TEST_COMPILE_CACHE: cache, NODE_COMPILE_CACHE: cache });
    const child = runGroup("node", ["-e", "console.log(process.env.NODE_COMPILE_CACHE)"], {
      env,
      encoding: "utf8",
    });
    expect(child.stdout.trim()).toBe(cache);
  });

  it("reruns each shard's failed test files once, to a report of its own", () => {
    const all = steps("test");
    const tests = all.findIndex((s) => /--shard=/.test(s));
    const rerun = all.findIndex((s) => /pnpm exec vitest run \$files/.test(s));
    expect(rerun).toBeGreaterThan(tests);
    const step = all[rerun] ?? "";
    const first = all[tests] ?? "";
    expect(field(step, "if")).toMatch(/^failure\(\) && /);
    expect(field(step, "if")).toContain(`steps.${field(first, "id")}.outcome == 'failure'`);
    expect(field(step, "continue-on-error")).toBe("true");
    expect(field(step, "FIRST_REPORT")).toBe(field(first, "RISA_CI_REPORT"));
    expect(field(step, "RISA_CI_REPORT")).not.toBe(field(first, "RISA_CI_REPORT"));
    expect(field(step, "RISA_CI_REPORT")).toContain("${{ matrix.shard }}");
  });

  // A hung test file fails the shard's step at its own cap, not the job at the job's: the
  // rerun, the upload and the verdict still run, and the land queue's head isn't held for
  // the job cap (RISA-2033).
  it("caps the shard's test step below the job's cap, and a timeout still reaches the rerun", () => {
    const all = steps("test");
    const first = all.find((s) => /--shard=/.test(s)) ?? "";
    const stepCap = Number(field(first, "timeout-minutes"));
    expect(Number(jobField("test", "timeout-minutes"))).toBe(30);
    expect(stepCap).toBeGreaterThan(0);
    expect(stepCap).toBeLessThan(Number(jobField("test", "timeout-minutes")));
    const rerun = all.find((s) => /pnpm exec vitest run \$files/.test(s)) ?? "";
    expect(field(rerun, "if")).toContain(`steps.${field(first, "id")}.outcome == 'failure'`);
  });

  // The shard's output in its own artifact, so a hung or failed shard's log can be read
  // after GitHub drops a cancelled job's own log (RISA-2033).
  it("tees the shard's vitest output into a log the always-run upload takes", () => {
    const all = steps("test");
    const first = all.find((s) => /--shard=/.test(s)) ?? "";
    const upload =
      all.find((s) => /uses: actions\/upload-artifact@/.test(s) && /name: reports-/.test(s)) ?? "";
    expect(field(upload, "if")).toBe("always()");
    const dir = (field(upload, "path") ?? "").replace("${{ runner.temp }}", "$RUNNER_TEMP");
    expect(dir).toMatch(/ci-reports\/$/);
    const line =
      runOf(first)
        .split("\n")
        .find((l) => l.startsWith("pnpm exec vitest run ")) ?? "";
    const log = /\s2>&1 \| tee "([^"]+)"$/.exec(line)?.[1] ?? "";
    expect(log.startsWith(dir)).toBe(true);
    expect(log).toContain("${{ matrix.shard }}");
    expect(log.endsWith(".json")).toBe(false);
    expect(runOf(first)).toContain(`mkdir -p "${dirname(log)}"`);
    // GitHub's default `bash -e` has no pipefail: without it the step's exit is tee's.
    const run = runOf(first).split("\n");
    const pipe = run.findIndex((l) => /\| tee /.test(l));
    const sets = run.findIndex((l) => /^set -(o pipefail|euo pipefail)\b/.test(l.trim()));
    expect(field(first, "shell") === "bash" || (sets >= 0 && sets < pipe)).toBe(true);
  });

  it("pulls no image: the shards' Postgres is the runner's own, up before the tests (RISA-4674)", () => {
    expect(workflow).not.toMatch(/^\s*(services|container|image):/m);
    expect(workflow).not.toMatch(/\bdocker (run|pull)\b/);
    const all = steps("test");
    const starts = all.findIndex((s) => /systemctl start postgresql/.test(s));
    expect(starts).toBeGreaterThan(-1);
    expect(starts).toBeLessThan(all.findIndex((s) => /--shard=/.test(s)));
  });

  it("uploads both of a shard's reports as its own artifact, pass or fail", () => {
    const all = steps("test");
    const upload = all.findIndex(
      (s) => /uses: actions\/upload-artifact@/.test(s) && /name: reports-/.test(s),
    );
    expect(upload).toBe(all.length - 1);
    const step = all[upload] ?? "";
    expect(field(step, "if")).toBe("always()");
    expect(field(step, "name")).toContain("${{ matrix.shard }}");
    const dir = field(step, "path") ?? "";
    for (const s of all.filter((x) => /RISA_CI_REPORT/.test(x)))
      expect(field(s, "RISA_CI_REPORT")?.startsWith(dir)).toBe(true);
  });

  it("skips every job on a pull request from a prd/ or hotfix/ branch, and only there", () => {
    // `prior` is skipped there too, so its `found` is empty.
    const pr = (/** @type {string} */ head) => ({
      "github.event_name": "pull_request",
      "github.head_ref": head,
      "github.ref": "refs/pull/7/merge",
      "needs.prior.outputs.found": "",
    });
    for (const name of ["prior", "static", "test", "verdict"]) {
      expect(runs(name, pr("prd/fixes-perf"))).toBe(false);
      expect(runs(name, pr("hotfix/x"))).toBe(false);
      expect(runs(name, pr("slice/fixes-perf/3"))).toBe(true);
      expect(runs(name, pr("feature/prd-x"))).toBe(true);
    }
    for (const name of ["static", "test", "verdict"])
      expect(runs(name, { ...push("refs/heads/main"), "needs.prior.outputs.found": "" })).toBe(true);
  });
});

/** A job's `if`, rendered for one event: does it run? */
const runs = (/** @type {string} */ name, /** @type {Record<string, string>} */ ctx) =>
  render(`\${{ ${(jobField(name, "if") ?? "").replace(/^"(.*)"$/, "$1")} }}`, ctx) === "true";
const push = (/** @type {string} */ ref) => ({
  "github.event_name": "push",
  "github.head_ref": "",
  "github.ref": ref,
});

describe("the CI workflow's prior job", () => {
  const lookup = stepOf("prior", /run: node ci\/prior-verdict\.mjs/);
  const upload = stepOf("prior", /uses: actions\/upload-artifact@/);
  const writer = stepOf("verdict", /run: node ci\/write-verdict\.mjs/);
  const verdictUpload = stepOf("verdict", /uses: actions\/upload-artifact@/);
  const pr = (/** @type {string} */ head) => ({
    "github.event_name": "pull_request",
    "github.head_ref": head,
    "github.ref": "refs/pull/7/merge",
  });
  const dispatch = {
    "github.event_name": "workflow_dispatch",
    "github.head_ref": "",
    "github.ref": "refs/heads/x",
  };
  const others = ["static", "test", "verdict"];

  it("runs only on a push to main and on a pull request", () => {
    expect(runs("prior", push("refs/heads/main"))).toBe(true);
    expect(runs("prior", pr("slice/x/1"))).toBe(true);
    expect(runs("prior", push(`refs/heads/${tiers.refPrefix}unit/slice/x`))).toBe(false);
    expect(runs("prior", dispatch)).toBe(false);
  });

  it("reads the Actions API, checks out the commit and its parents, and exposes found", () => {
    expect(job("prior")).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}actions: read$/m);
    expect(field(stepOf("prior", /uses: actions\/checkout@/), "fetch-depth")).toBe("2");
    expect(steps("prior").some((s) => /pnpm install/.test(s))).toBe(false);
    expect(job("prior")).toMatch(/^ {4}outputs:\n {6}found: \$\{\{ steps\.prior\.outputs\.found \}\}$/m);
    expect(field(lookup, "id")).toBe("prior");
    expect(field(lookup, "GH_TOKEN")).toBe("${{ github.token }}");
    expect(field(lookup, "PRIOR_SHA")).toBe("${{ github.sha }}");
    expect(field(lookup, "VERDICT_COMMIT")).toBe(field(writer, "VERDICT_COMMIT"));
    expect(field(lookup, "VERDICT_RUN_ID")).toBe(field(writer, "VERDICT_RUN_ID"));
  });

  it("uploads the verdict it carries only on found, as the verdict job does", () => {
    expect(steps("prior").indexOf(upload)).toBeGreaterThan(steps("prior").indexOf(lookup));
    expect(field(upload, "if")).toBe("steps.prior.outputs.found == 'true'");
    expect(field(upload, "uses")).toBe(field(verdictUpload, "uses"));
    expect(field(upload, "name")).toBe(VERDICT_ARTIFACT);
    expect(field(upload, "path")).toBe(field(lookup, "VERDICT_OUT"));
    expect(basename(field(upload, "path") ?? "")).toBe(VERDICT_FILE);
    for (const key of ["if-no-files-found", "retention-days", "overwrite"])
      expect(field(upload, key)).toBe(field(verdictUpload, key));
  });

  it("is needed by every other job, which skip on found and run otherwise", () => {
    expect(jobField("static", "needs")).toBe("prior");
    expect(jobField("test", "needs")).toBe("prior");
    for (const event of [push("refs/heads/main"), pr("slice/x/1"), pr("feature/y")])
      for (const name of others) {
        expect(runs(name, { ...event, "needs.prior.outputs.found": "true" })).toBe(false);
        expect(runs(name, { ...event, "needs.prior.outputs.found": "false" })).toBe(true);
      }
  });

  it("leaves found empty on a ci/ push or a dispatch, where every other job runs", () => {
    for (const event of [push(`refs/heads/${tiers.refPrefix}unit/slice/x`), dispatch])
      for (const name of others) expect(runs(name, { ...event, "needs.prior.outputs.found": "" })).toBe(true);
  });

  it("keeps every job skipped on a prd/ or hotfix/ pull request", () => {
    for (const head of ["prd/x", "hotfix/y"]) {
      expect(runs("prior", pr(head))).toBe(false);
      for (const name of others)
        expect(runs(name, { ...pr(head), "needs.prior.outputs.found": "" })).toBe(false);
    }
  });
});

describe("the CI workflow's checkout", () => {
  it("fetches the full history and its tags where docs:headings runs, so it finds the last v* tag", () => {
    const checkout = stepOf("static", /uses: actions\/checkout@/);
    expect(checkout).not.toBe("");
    // A shallow checkout has no v* tag reachable from HEAD: the headings check passes vacuously.
    expect(field(checkout, "fetch-depth")).toBe("0");
    expect(field(checkout, "fetch-tags")).not.toBe("false");
  });
});

describe("the CI workflow's verdict", () => {
  const writer = stepOf("verdict", /run: node ci\/write-verdict\.mjs/);
  const upload = stepOf("verdict", /uses: actions\/upload-artifact@/);
  const download = stepOf("verdict", /uses: actions\/download-artifact@/);

  it("needs prior, the static job and every shard, and runs whatever they did", () => {
    expect(jobField("verdict", "needs")).toBe("[prior, static, test]");
    expect(jobField("verdict", "if")).toMatch(/^always\(\) && /);
  });

  it("is written and uploaded on success and failure alike, after the shards' reports are fetched", () => {
    expect(writer).not.toBe("");
    expect(upload).not.toBe("");
    expect(field(writer, "if")).toBe("always()");
    expect(field(upload, "if")).toBe("always()");
    const all = steps("verdict");
    expect(all.indexOf(download)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(writer)).toBeGreaterThan(all.indexOf(download));
    expect(all.indexOf(upload)).toBeGreaterThan(all.indexOf(writer));
  });

  it("is uploaded under the name ci run --wait downloads, as the file it reads", () => {
    expect(field(upload, "name")).toBe(VERDICT_ARTIFACT);
    expect(field(upload, "path")).toBe(field(writer, "VERDICT_OUT"));
    expect(basename(field(upload, "path") ?? "")).toBe(VERDICT_FILE);
  });

  it("hands the writer every shard's report and rerun, as the shards uploaded them", () => {
    const shards = steps("test");
    const first = shards.find((s) => /--shard=/.test(s)) ?? "";
    const rerun = shards.find((s) => /pnpm exec vitest run \$files/.test(s)) ?? "";
    const shardUpload =
      shards.find((s) => /uses: actions\/upload-artifact@/.test(s) && /name: reports-/.test(s)) ?? "";
    expect(field(download, "pattern")).toBe(
      (field(shardUpload, "name") ?? "").replace("${{ matrix.shard }}", "*"),
    );
    expect(field(download, "merge-multiple")).toBe("true");
    // A shard's report at <upload path>/<rel>/<file> lands at <download path>/<rel>/<file>.
    const landed = (/** @type {string} */ report) =>
      dirname(report).replace(field(shardUpload, "path") ?? "", `${field(download, "path")}/`);
    expect(field(writer, "VERDICT_REPORT")).toBe(landed(field(first, "RISA_CI_REPORT") ?? ""));
    expect(field(writer, "VERDICT_RERUN")).toBe(landed(field(rerun, "RISA_CI_REPORT") ?? ""));
    expect(field(writer, "VERDICT_REPORT")).not.toBe(field(writer, "VERDICT_RERUN"));
    expect(field(writer, "VERDICT_SHARDS")).toBe(String(SHARDS));
  });

  it("hands the writer shard 1's runs of the quarantined files, which never fail the shard (RISA-3608)", () => {
    const step = stepOf("test", /RISA_QUARANTINE_RUN=/);
    expect(field(step, "if")).toContain("matrix.shard == 1");
    expect(field(step, "continue-on-error")).toBe("true");
    const upload = stepOf("test", /name: reports-/);
    const dir = (field(step, "RISA_CI_REPORT") ?? "").replace(
      field(upload, "path") ?? "",
      `${field(download, "path")}/`,
    );
    expect(field(writer, "VERDICT_QUARANTINE")).toBe(dirname(dir));
    expect(field(writer, "VERDICT_QUARANTINE")).not.toBe(field(writer, "VERDICT_RERUN"));
  });

  it("hands the writer the static job's log, which keeps its checks' exit code (RISA-1541)", () => {
    const check = stepOf("static", /\| tee "\$log"/);
    expect(check).toMatch(/log="\$RUNNER_TEMP\/ci-reports\/static\/static\.log"/);
    expect(check).toMatch(/code=\$\{PIPESTATUS\[0\]\}/);
    expect(check).toMatch(/exit "\$code"/);
    const logUpload = stepOf("static", /uses: actions\/upload-artifact@/);
    expect(field(logUpload, "if")).toBe("always()");
    expect(field(logUpload, "name")).toMatch(/^reports-/);
    expect(field(logUpload, "path")).toBe("${{ runner.temp }}/ci-reports/");
    expect(field(writer, "STATIC_LOG")).toBe("${{ runner.temp }}/ci-reports/static/static.log");
    expect(field(writer, "TEST_OUTCOME")).toBe("${{ needs.test.result }}");
  });

  it("hands the writer shard 1's file-to-tier map, its own artifact, never a reports-* one", () => {
    const list = stepOf("test", /vitest list --filesOnly/);
    const upload = stepOf("test", /name: tier-map/);
    const step = stepOf("test", /--shard=/);
    for (const s of [list, upload]) expect(field(s, "if")).toBe("matrix.shard == 1");
    for (const project of runOf(step).match(/--project \S+/g) ?? []) expect(runOf(list)).toContain(project);
    const file = field(upload, "path") ?? "";
    expect(runOf(list)).toContain(`--json="${file.replace("${{ runner.temp }}", "$RUNNER_TEMP")}"`);
    for (const job of ["static", "test"])
      for (const s of steps(job).filter((x) => /name: reports-/.test(x)))
        expect(file.startsWith(field(s, "path") ?? "")).toBe(false);
    const fetch = stepOf("verdict", /name: tier-map/);
    expect(field(fetch, "uses")).toMatch(/^actions\/download-artifact@/);
    expect(field(fetch, "pattern")).toBeUndefined();
    expect(steps("verdict").indexOf(fetch)).toBeLessThan(steps("verdict").indexOf(writer));
    expect(field(writer, "VERDICT_PROJECTS")).toBe(`${field(fetch, "path")}/${basename(file)}`);
  });

  it("hands the writer a failure when the static job or any shard failed, and the static job's outcome", () => {
    const outcome = (/** @type {string} */ stat, /** @type {string} */ test) =>
      render(field(writer, "CHECK_OUTCOME") ?? "", {
        "needs.static.result": stat,
        "needs.test.result": test,
      });
    expect(outcome("success", "success")).toBe("success");
    expect(outcome("failure", "success")).toBe("failure");
    expect(outcome("success", "failure")).toBe("failure");
    expect(outcome("failure", "cancelled")).toBe("failure");
    expect(outcome("success", "cancelled")).toBe("cancelled");
    expect(outcome("skipped", "success")).toBe("cancelled");
    expect(field(writer, "STATIC_OUTCOME")).toBe("${{ needs.static.result }}");
  });
});

describe("a verdict the workflow writes", () => {
  const SHA = "c".repeat(40);
  /** @type {string[]} */ const dirs = [];
  const temp = () => {
    const d = tempDir("risa-verdict-");
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) removeTemp(d);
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

  /**
   * The writer on the workflow's env, in a throwaway dir: in-process (writeVerdict, the
   * whole of main), or with SPAWN as the workflow runs it, `node ci/write-verdict.mjs`.
   */
  const write = async (/** @type {Record<string, string>} */ env, spawn = false) => {
    const dir = temp();
    const out = join(dir, "verdict", VERDICT_FILE);
    const all = {
      ...process.env,
      VERDICT_OUT: out,
      VERDICT_COMMIT: SHA,
      VERDICT_RUN_ID: "7",
      VERDICT_REF: "main",
      ...env,
    };
    if (!spawn) return (await writeVerdict(all, dir)).out;
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("./write-verdict.mjs", import.meta.url))], {
      cwd: dir,
      encoding: "utf8",
      env: all,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^verdict: green · /m);
    return out;
  };

  it("reads back green when the check passed, the writer run as the workflow runs it", async () => {
    const { verdict } = readBack(await write({ CHECK_OUTCOME: "success" }, true));
    expect(verdict).toMatchObject({ kind: "green", commit: SHA, runId: "7" });
    expect(verdictLines(verdict)[0]).toMatch(/^verdict: green · \S+ · cccccccc · run 7$/);
  });

  it("reads back a failure naming the failing tests, from vitest's report", async () => {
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
    const out = await write({ CHECK_OUTCOME: "failure", VERDICT_REPORT: report });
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

  it("reads back a failure with no report (a lint or format failure) as file, never green", async () => {
    const { verdict } = readBack(await write({ CHECK_OUTCOME: "failure", VERDICT_REPORT: "/nonexistent" }));
    expect(verdict?.kind).toBe("file");
    expect(verdict?.failed.tests).toEqual([]);
    expect(verdict?.failed.jobs.length).toBeGreaterThan(0);
  });

  it("says a report that won't parse, and still writes the verdict (RISA-2819)", async () => {
    const report = join(temp(), "vitest.json");
    writeFileSync(report, "{ cut short");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { verdict } = readBack(await write({ CHECK_OUTCOME: "failure", VERDICT_REPORT: report }));
      expect(verdict?.kind).toBe("file");
      const lines = error.mock.calls.map(([l]) => String(l));
      expect(lines.filter((l) => l.startsWith("write-verdict:") && l.includes(report))).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  it("reads back infra when the check never ran", async () => {
    const { verdict } = readBack(await write({ CHECK_OUTCOME: "skipped" }));
    expect(verdict?.kind).toBe("infra");
  });

  it("names the tier of the ci/ ref it ran on", async () => {
    const tier = tiers.tiers.at(-1);
    const { verdict } = readBack(
      await write({ CHECK_OUTCOME: "success", VERDICT_REF: `${tiers.refPrefix}${tier}/x` }),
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
    for (const d of dirs.splice(0)) removeTemp(d);
  });

  it("is a flake when every failed test passed on the rerun, read back and through the release gate", async () => {
    const dir = tempDir("risa-verdict-");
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
    await writeVerdict(
      {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "9",
        VERDICT_REF: "main",
        CHECK_OUTCOME: "failure",
        VERDICT_REPORT: firstFile,
        VERDICT_RERUN: rerunFile,
      },
      dir,
    );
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
    for (const d of dirs.splice(0)) removeTemp(d);
  });

  it("lists every entry, and gives a listed test the setup skipped its status", () => {
    const v = verdict({ quarantine: list });
    expect(v.quarantineList).toEqual([
      { file: A, name: "a suite one", item: "B-7" },
      { file: B, name: "b one", item: "B-8" },
    ]);
    expect(v.quarantined).toEqual([{ file: A, name: "a suite one", status: "skipped" }]);
  });

  it("reports a listed test's outcome over the quarantine's runs, broken when it failed every one (RISA-3608)", () => {
    const run = (/** @type {string} */ a, /** @type {string} */ b) => ({
      testResults: [
        { name: A, assertionResults: [{ fullName: "a suite one", status: a }] },
        { name: B, assertionResults: [{ fullName: "b one", status: b }] },
      ],
    });
    const v = verdict({
      quarantine: list,
      quarantineRuns: [run("failed", "failed"), run("failed", "passed")],
    });
    expect(v.kind).toBe("green");
    expect(v.quarantined).toEqual([
      { file: A, name: "a suite one", status: "broken", runs: 2, failures: 2 },
      { file: B, name: "b one", status: "flaky", runs: 2, failures: 1 },
    ]);
    expect(verdictLines(v).join("\n")).toMatch(/broken, not a flake/);
  });

  it("keeps both empty with no list", () => {
    for (const quarantine of [undefined, null]) {
      const v = verdict({ quarantine });
      expect(v.quarantineList).toEqual([]);
      expect(v.quarantined).toEqual([]);
    }
  });

  it("reads the checkout's list by risa.json's paths.quarantine, read back and printed", async () => {
    const dir = tempDir("risa-verdict-");
    dirs.push(dir);
    const own = JSON.parse(readFileSync(new URL("risa.json", root), "utf8"));
    writeFileSync(join(dir, "risa.json"), JSON.stringify(own));
    const listFile = join(dir, own.paths.quarantine);
    mkdirSync(dirname(listFile), { recursive: true });
    writeFileSync(listFile, `${A}\ta suite one\tRISA-7\n`);
    const reportFile = join(dir, "vitest.json");
    writeFileSync(reportFile, JSON.stringify(report));
    const out = join(dir, "verdict", VERDICT_FILE);
    await writeVerdict(
      {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "3",
        VERDICT_REF: "main",
        CHECK_OUTCOME: "success",
        VERDICT_REPORT: reportFile,
      },
      dir,
    );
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

  it("leaves both empty when the checkout's list file is missing", async () => {
    const dir = tempDir("risa-verdict-");
    dirs.push(dir);
    writeFileSync(join(dir, "risa.json"), readFileSync(new URL("risa.json", root), "utf8"));
    const out = join(dir, "verdict.json");
    await writeVerdict(
      {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "3",
        CHECK_OUTCOME: "success",
      },
      dir,
    );
    const v = JSON.parse(readFileSync(out, "utf8"));
    expect(v.quarantineList).toEqual([]);
    expect(v.quarantined).toEqual([]);
  });
});

describe("a verdict from the shards' reports", () => {
  const SHA = "f".repeat(40);
  const A = "ci/a.test.mjs";
  const B = "ci/b.test.mjs";
  /** A vitest report of one file per entry, each `[file, { name: status }]`. */
  const report = (/** @type {[string, Record<string, string>][]} */ files) => ({
    testResults: files.map(([name, tests]) => ({
      name,
      status: Object.values(tests).includes("failed") ? "failed" : "passed",
      assertionResults: Object.entries(tests).map(([fullName, s]) => ({ fullName, status: s })),
    })),
  });
  /** @type {string[]} */ const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) removeTemp(d);
  });

  /**
   * The writer run as the verdict job runs it: each shard's reports in reports/ and
   * reruns/, FILES (path: text) written in its checkout first.
   */
  const write = async (
    /** @type {{ reports: any[], reruns?: any[], env: Record<string, string>, list?: boolean, files?: Record<string, string> }} */ o,
  ) => {
    const dir = tempDir("risa-verdict-");
    dirs.push(dir);
    for (const [path, text] of Object.entries(o.files ?? {})) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    /** @type {Record<string, string[]>} */ const paths = { reports: [], reruns: [] };
    for (const [kind, list] of /** @type {const} */ ([
      ["reports", o.reports],
      ["reruns", o.reruns ?? []],
    ])) {
      mkdirSync(join(dir, kind), { recursive: true });
      list.forEach((r, i) => {
        const file = join(dir, kind, `vitest-${i + 1}.json`);
        writeFileSync(file, JSON.stringify(r));
        paths[kind]?.push(file);
      });
    }
    const out = join(dir, "verdict", VERDICT_FILE);
    await writeVerdict(
      {
        ...process.env,
        VERDICT_OUT: out,
        VERDICT_COMMIT: SHA,
        VERDICT_RUN_ID: "11",
        VERDICT_REF: "main",
        VERDICT_SHARDS: String(o.reports.length),
        VERDICT_REPORT: o.list ? (paths.reports ?? []).join(",") : join(dir, "reports"),
        VERDICT_RERUN: o.list ? (paths.reruns ?? []).join("\n") : join(dir, "reruns"),
        ...o.env,
      },
      dir,
    );
    return JSON.parse(readFileSync(out, "utf8"));
  };
  const failing = report([[A, { "a one": "failed", "a two": "passed" }]]);
  const clean = report([[B, { "b one": "passed" }]]);

  it("joins a failing shard and a clean one into one verdict naming the failure, from a folder or a list", async () => {
    for (const list of [false, true]) {
      const v = await write({ reports: [failing, clean], env: { CHECK_OUTCOME: "failure" }, list });
      expect(v.kind).toBe("file");
      expect(v.failed.files).toEqual([A]);
      expect(v.failed.tests.map((/** @type {{ name: string }} */ t) => t.name)).toEqual(["a one"]);
      expect(v.failed.unnamedJobs).toEqual([]);
      expect(verdictLines(v).join("\n")).toMatch(/a\.test\.mjs: a one/);
    }
  });

  it("is a flake when every shard's failure passes on its rerun", async () => {
    const failingB = report([[B, { "b one": "failed" }]]);
    const v = await write({
      reports: [failing, failingB],
      reruns: [report([[A, { "a one": "passed" }]]), report([[B, { "b one": "passed" }]])],
      env: { CHECK_OUTCOME: "failure", STATIC_OUTCOME: "success" },
    });
    expect(v.kind).toBe("flake");
    expect(v.flaky.map((/** @type {{ file: string }} */ t) => t.file)).toEqual([A, B]);
    expect(v.afterRerun).toEqual({ files: [], tests: [] });
  });

  it("is file when one shard's rerun is missing", async () => {
    const failingB = report([[B, { "b one": "failed" }]]);
    const v = await write({
      reports: [failing, failingB],
      reruns: [report([[A, { "a one": "passed" }]])],
      env: { CHECK_OUTCOME: "failure", STATIC_OUTCOME: "success" },
    });
    expect(v.kind).toBe("file");
  });

  it("is a failure when the static job failed and the shards are clean", async () => {
    const v = await write({
      reports: [clean, report([[A, { "a two": "passed" }]])],
      env: { CHECK_OUTCOME: "failure", STATIC_OUTCOME: "failure" },
    });
    expect(v.kind).toBe("file");
    expect(v.failed.tests).toEqual([]);
    expect(v.failed.unnamedJobs.length).toBeGreaterThan(0);
  });

  it("is never a flake when the static job failed or a shard left no report", () => {
    const flaky = { report: [failing, clean], rerun: [report([[A, { "a one": "passed" }]])] };
    const base = { commit: SHA, runId: "11", tier: "unit", jobs: ["check"], outcome: "failure" };
    expect(buildVerdict({ ...base, ...flaky, shards: 2, staticOutcome: "success" }).kind).toBe("flake");
    const broken = buildVerdict({ ...base, ...flaky, shards: 2, staticOutcome: "failure" });
    expect(broken.kind).toBe("file");
    expect(broken.failed.unnamedJobs).toEqual(["static"]);
    expect(buildVerdict({ ...base, ...flaky, shards: 3 }).kind).toBe("file");
  });

  it("names a cancelled or skipped static job, whatever the tests did, so it never counts as made (RISA-5811)", () => {
    const base = { commit: SHA, runId: "11", tier: "unit", jobs: ["check"], shards: 2 };
    const flaky = { report: [failing, clean], rerun: [report([[A, { "a one": "passed" }]])] };
    for (const staticOutcome of ["cancelled", "skipped"]) {
      const flake = buildVerdict({
        ...base,
        ...flaky,
        outcome: "failure",
        staticOutcome,
        testOutcome: "failure",
      });
      expect([flake.kind, flake.infra.jobs, staticDone(flake)]).toEqual(["flake", ["static"], false]);
      const alone = buildVerdict({ ...base, outcome: "cancelled", staticOutcome, testOutcome: "success" });
      expect([alone.kind, alone.infra.jobs]).toEqual(["infra", ["static"]]);
      const both = buildVerdict({ ...base, outcome: "cancelled", staticOutcome, testOutcome: "cancelled" });
      expect(both.infra.jobs).toEqual(["static", "test"]);
    }
    const made = buildVerdict({ ...base, ...flaky, outcome: "failure", staticOutcome: "success" });
    expect([made.kind, staticDone(made)]).toEqual(["flake", true]);
  });

  it("stays green when a passing run's tier total is over its ceiling, its breaches naming the files that grew", async () => {
    const C = "loops/c.test.mjs";
    const table = {
      ceiling: 120,
      tiers: { "core:unit": { ceiling: 50 } },
      files: { [A]: 10, [B]: 20, [C]: 5 },
    };
    const map = JSON.stringify([
      { file: A, projectName: "core:unit" },
      { file: B, projectName: "core:unit" },
      { file: C, projectName: "tooling:unit" },
    ]);
    /** A passing shard's report, each file run for its seconds. */
    const timed = (/** @type {Record<string, number>} */ secs) => ({
      testResults: Object.entries(secs).map(([name, s]) => ({
        name,
        status: "passed",
        startTime: 1000,
        endTime: 1000 + s * 1000,
        assertionResults: [{ fullName: `${name} runs`, status: "passed" }],
      })),
    });
    /** The writer over a passing run of SECS, the table in its checkout, and the map unless WITHMAP is false. */
    const run = (/** @type {Record<string, number>} */ secs, withMap = true) =>
      write({
        reports: [timed(secs)],
        env: {
          CHECK_OUTCOME: "success",
          STATIC_OUTCOME: "success",
          ...(withMap ? { VERDICT_PROJECTS: "map.json" } : {}),
        },
        files: { "ci/test-times.json": JSON.stringify(table), "map.json": map },
      });
    const verdicts = [
      await run({ [A]: 12, [B]: 45, [C]: 100 }),
      await run({ [A]: 12, [B]: 30, [C]: 100 }),
      await run({ [A]: 12, [B]: 45 }, false),
    ];
    expect(verdicts.map((v) => v.kind)).toEqual(["green", "green", "green"]);
    expect(verdicts[0].time.jobs).toEqual(["test"]);
    expect(verdicts[0].time.breaches).toEqual([
      expect.objectContaining({
        job: "test",
        measure: "core:unit",
        seconds: 57,
        verdict: "warn",
        armed: false,
      }),
    ]);
    expect(verdicts[0].time.breaches[0].detail.slice(1)).toEqual([`+25 s  45 s  ${B}`, `+2 s  12 s  ${A}`]);
  });

  it('records why the tier check didn\'t run as time.off, and "" when it ran', () => {
    const base = { commit: SHA, runId: "11", tier: "unit", jobs: ["check"], outcome: "success" };
    const off = buildVerdict({ ...base, tierCheckOff: "no file-to-tier map" });
    expect(off.time).toEqual({ jobs: [], breaches: [], off: "no file-to-tier map" });
    const ran = buildVerdict({ ...base, tierCheck: { table: { ceiling: 120, files: {} }, map: {} } });
    expect(ran.time.off).toBe("");
  });

  it("names the failed job test or static from the static job's outcome, else the tier's first job", () => {
    const base = { commit: SHA, runId: "11", tier: "unit", jobs: ["check"], outcome: "failure", shards: 2 };
    const tested = buildVerdict({ ...base, report: [failing, clean], staticOutcome: "success" });
    expect(tested.failed.jobs).toEqual(["test"]);
    expect(tested.failed.tests.map((/** @type {{ job: string }} */ t) => t.job)).toEqual(["test"]);
    const statik = buildVerdict({ ...base, report: [clean, clean], staticOutcome: "failure" });
    expect(statik.failed.jobs).toEqual(["static"]);
    expect(statik.failed.unnamedJobs).toEqual(["static"]);
    expect(buildVerdict({ ...base, report: [failing, clean] }).failed.jobs).toEqual(["check"]);
    const never = buildVerdict({ ...base, outcome: "cancelled", staticOutcome: "success" });
    expect(never.infra.jobs).toEqual(["test"]);
  });
});
