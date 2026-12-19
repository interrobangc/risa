// `risa orchestrator start` (RISA-2214): its route, and the command run end to end through
// bin/risa on a fixture repo, built once in a beforeAll (RISA-4362).
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findRoute } from "./route.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { secs } from "../test-support/scaled-secs.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

describe("orchestrator start (RISA-2214)", () => {
  const trunk = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).branches.trunk;
  const plans = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).paths.plans;

  /** A temp repo on the sample config with bin/risa, the front door, the digest and a fictional plan for `gizmo`. */
  function fixture() {
    const root = realpathSync(tempDir("routes-orchestrator-"));
    roots.push(root);
    const repo = join(root, "repo");
    mkdirSync(join(repo, "bin"), { recursive: true });
    mkdirSync(join(repo, plans), { recursive: true });
    copyLoops(repo, {
      roots: ["loops/commands/cli.ts", "loops/commands/launch.ts", "loops/dispatch/start-digest.ts"],
      extra: ["shared/lib.sh"],
    });
    copyFileSync(join(ROOT, "bin/risa"), join(repo, "bin/risa"));
    copyFileSync(SAMPLE_CONFIG, join(repo, "risa.json"));
    writeFileSync(
      join(repo, plans, "gizmo-plan.md"),
      [
        "# gizmo: plan",
        "",
        "## Status",
        "",
        "**Now:** wave 1.",
        "",
        "| Slice | Wave | State |",
        "| ----- | ---- | ----- |",
        "| 1 | 1 | to do |",
        "",
        "## How to run this plan",
        "",
        "One wave.",
        "",
        "## Slice 1: Sprocket",
        "",
        "Stack: no · Reads: none · Tests: unit",
        "",
      ].join("\n"),
    );
    const git = (/** @type {string[]} */ ...a) =>
      expect(runGroup("git", ["-C", repo, ...a], { limit: secs(60) }).status).toBe(0);
    git("init", "-q", "-b", trunk);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init", "--no-verify");
    const home = join(root, "home");
    mkdirSync(home);
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH"].includes(k),
        ),
      ),
      HOME: home,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      NVM_DIR: join(home, "nvm"),
      RISA_MACHINE_CONFIG: "",
      RISA_NO_PIN: "1",
      RISA_JOBS_DIR: join(root, "jobs"),
    };
    const risa = (/** @type {string[]} */ ...args) =>
      runGroup(join(repo, "bin/risa"), args, { cwd: repo, env, encoding: "utf8", limit: secs(40) });
    return { risa };
  }
  /** @type {string[]} */
  const roots = [];
  /** @type {ReturnType<typeof fixture>} */
  let f;
  beforeAll(() => {
    f = fixture();
  });
  afterAll(() => roots.forEach((r) => removeTemp(r)));

  it("routes to arms.ts in the dispatch context", () => {
    expect(findRoute("orchestrator")).toMatchObject({
      kind: "ts",
      context: "dispatch",
      file: "loops/commands/arms.ts",
    });
  });

  // Three node starts over large graphs (launch.ts, cli.ts, then arms.ts's start-digest.ts):
  // ~11 s at a load of 13 before the scale starts, so more than the default limit allows
  // (RISA-4362). The child's own 40 s bound ends a hang first, naming its output.
  it("prints the digest's seven parts for a topic", { timeout: scaledWait(45_000) }, () => {
    const r = f.risa("orchestrator", "start", "gizmo");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const heads = String(r.stdout)
      .split("\n")
      .filter((l) => l.startsWith("### "))
      .map((l) => l.replace(/ \(.*\)$/, ""));
    expect(heads).toEqual([
      "### Status",
      "### How to run this plan",
      "### Slices to run",
      "### The open wave",
      "### Jobs",
      "### Anchors",
      "### Preferences",
    ]);
  });

  it("prints the usage with exit 2 for any other subcommand", () => {
    const nope = f.risa("orchestrator", "nope");
    expect(nope.status).toBe(2);
    expect(String(nope.stderr)).toContain("orchestrator start <topic>");
    expect(String(nope.stdout)).toBe("");
  });
});
