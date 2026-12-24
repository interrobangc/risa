// The workshop's scripts as an older release starts them: a dispatcher, a rotation and a lander run them by
// path from the project's pinned release, so each path and command line below is a contract. Each line is
// written out as its starter builds it, never taken from it: a change to both would pass.
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { releaseCommand } from "../sessions/door.ts";
import { git, makeRepo, newShEnv } from "../test-support/new-sh-fixture.ts";
import { env as recoverEnv, loops, main, useRecoverRepo } from "../test-support/recover-fixture.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

describe("the workshop's scripts, by an older release's command lines", () => {
  let root = "";
  let repo = "";
  /** @type {Record<string, string | undefined>} */
  let env = {};
  /** CMD ARGS from the main checkout, as a tick runs it. @param {string} cmd @param {string[]} args */
  const run = (cmd, args) => {
    const r = runGroup(cmd, args, { cwd: repo, env, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, said: `${r.stdout}${r.stderr}` };
  };
  const script = (/** @type {string} */ name) => join(repo, "loops/commands", name);
  const tree = (/** @type {string} */ name) => join(repo, ".loops", name);

  beforeAll(() => {
    root = tempDir("old-paths-");
    repo = join(root, "repo");
    // The tidy clears folders of the machine's too: each is one of this test's own.
    const own = Object.fromEntries(
      ["JOBS_DIR", "ASKS_DIR", "RELEASES_DIR", "TMP_ROOT"].map((n) => [
        `RISA_${n}`,
        join(root, n.toLowerCase()),
      ]),
    );
    env = newShEnv(root, { ...own, HOME: join(root, "home"), RISA_MAIN: repo, RISA_ASK_NOTIFY: "" });
    mkdirSync(join(root, "home"));
    env.RISA_CONFIG = makeRepo(repo, { tool: true });
  });
  afterAll(() => removeTemp(root));

  it("are where a release is asked for them", () => {
    for (const name of ["new.sh", "rm.sh", "tidy-cli.ts"])
      expect(releaseCommand(join(repo, "loops"), name)).toBe(script(name));
  });

  it("new.sh prd <topic> (dispatch/start-door.ts), stack.sh down <name> --if-up (build/handoff-stack.ts), rm.sh <name> --no-registry (dispatch/launch-left.ts)", () => {
    const made = run("bash", [script("new.sh"), "prd", "shelf"]);
    expect(made.status, made.said).toBe(0);
    expect(git(tree("shelf"), "branch", "--show-current")).toBe("prd/shelf");
    const down = run("bash", [script("stack.sh"), "down", "shelf", "--if-up"]);
    expect(down.status, down.said).toBe(0);
    expect(down.stdout).toContain("Stack down for shelf");
    const again = run("bash", [script("stack.sh"), "down", "shelf", "--if-up"]);
    expect([again.status, again.said]).toEqual([0, ""]);
    const gone = run("bash", [script("rm.sh"), "shelf", "--no-registry"]);
    expect(gone.status, gone.said).toBe(0);
    expect(existsSync(tree("shelf"))).toBe(false);
  });

  it("rm.sh <name> --no-registry --force (dispatch/launch-left.ts), after a refusal without it", () => {
    expect(run("bash", [script("new.sh"), "prd", "mill"]).status).toBe(0);
    writeFileSync(join(tree("mill"), "wip.txt"), "uncommitted\n");
    expect(run("bash", [script("rm.sh"), "mill", "--no-registry"]).status).toBe(1);
    expect(existsSync(tree("mill"))).toBe(true);
    const forced = run("bash", [script("rm.sh"), "mill", "--no-registry", "--force"]);
    expect(forced.status, forced.said).toBe(0);
    expect(existsSync(tree("mill"))).toBe(false);
  });

  it("tidy-cli.ts --yes (dispatch/step-tidy.ts)", () => {
    const old = tree("old.txt");
    writeFileSync(old, "scratch\n");
    const at = new Date(Date.now() - 30 * 86_400_000);
    utimesSync(old, at, at);
    const r = run("node", [join(import.meta.dirname, "tidy-cli.ts"), "--yes"]);
    expect(r.status, r.said).toBe(0);
    expect(existsSync(old)).toBe(false);
    // The tick says how a tidy went by its last line (tidyResult).
    expect(r.said.trim().split("\n").at(-1)).toMatch(/^tidy: went through \d+ safe$/);
  });
});

describe("recover.sh, by the watchdog's command line", () => {
  useRecoverRepo();
  it("recover.sh --unattended (dispatch/watchdog.ts) runs as a program, and answers 75 while another recover runs", () => {
    writeFileSync(join(loops, ".recover.lock"), `${process.pid}\n`);
    const r = runGroup(join(main, "loops/commands/recover.sh"), ["--unattended"], {
      cwd: main,
      env: recoverEnv,
      encoding: "utf8",
    });
    rmSync(join(loops, ".recover.lock"));
    expect(r.status, r.stderr).toBe(75);
  });
});
