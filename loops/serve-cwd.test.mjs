// `serve` with no name (RISA-1336): run inside a `.loops/<topic>` worktree it
// names that worktree to the serve hook, as `serve <topic>` would; in the main
// checkout the hook still gets no name, and asks which. On a throwaway sample
// repo whose serve hook logs its arguments, and asks as a project's does.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, ...inherited } = process.env;
const HOOK = `#!/usr/bin/env bash
echo "serve $*" >> "$SERVE_LOG"
[[ -n \${1:-} && \${1:-} != -* ]] || { echo "which worktree? (risa serve <name>; risa status lists them)" >&2; exit 1; }
echo "$1 is running"
`;

let tmp, main, log, env;
beforeAll(() => {
  tmp = realpathSync(tempDir("serve-cwd-"));
  main = join(tmp, "repo");
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.hooks = { ...config.hooks, serve: "bash tools/serve-hook.sh" };
  const configFile = join(tmp, "risa.json");
  writeFileSync(configFile, JSON.stringify(config));
  makeRepo(main, { config: configFile, files: { "tools/serve-hook.sh": HOOK } });
  mkdirSync(join(main, ".loops"));
  execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "prd/topic", join(main, ".loops/topic")], {
    stdio: "pipe",
  });
  log = join(tmp, "serve.log");
  env = { ...inherited, RISA_MACHINE_CONFIG: "", SERVE_LOG: log };
});
afterAll(() => removeTemp(tmp));

const serve = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  rmSync(log, { force: true });
  const r = spawnSync("bash", [join(main, "loops/prd.sh"), "serve", ...args], { cwd, env, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr, calls: readFileSync(log, "utf8") };
};

describe("serve with no name (RISA-1336)", () => {
  it("in a .loops/<topic> worktree, acts on <topic>", () => {
    const wt = join(main, ".loops/topic");
    expect(serve(wt, ["--restart"])).toMatchObject({ status: 0, calls: "serve topic --restart\n" });
    // From a folder inside it, too.
    mkdirSync(join(wt, "sub"), { recursive: true });
    expect(serve(join(wt, "sub"), ["--restart"])).toMatchObject({
      status: 0,
      calls: "serve topic --restart\n",
    });
    expect(serve(wt, [])).toMatchObject({ status: 0, calls: "serve topic\n" });
  });

  it("a name given wins over the worktree the shell is in", () => {
    expect(serve(join(main, ".loops/topic"), ["other", "--restart"])).toMatchObject({
      calls: "serve other --restart\n",
    });
  });

  it("in the main checkout, still asks which", () => {
    const r = serve(main, ["--restart"]);
    expect(r.status).not.toBe(0);
    expect(r.calls).toBe("serve --restart\n");
    expect(r.stderr).toMatch(/which worktree\?/);
  });
});
