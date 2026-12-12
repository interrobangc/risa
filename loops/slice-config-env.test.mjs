// A found config from another checkout doesn't stick (RISA-1356): a slice agent's
// shell inherits RISA_CONFIG and its mark RISA_CONFIG_FOUND from its orchestrator's
// session, pointing at the PRD worktree's config. Run in a slice worktree whose config
// differs, a risa command, its check and the Node loader read the slice's; run in the
// PRD worktree, the PRD's; a pinned RISA_CONFIG (no mark) stays. On the sample project
// in a temp dir, with no machine config (find_repo's unlisted path).
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeRepo } from "./sample-project/repo.mjs";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";

describe("a found config from the PRD worktree, in a slice worktree", () => {
  let root = "";
  let main = "";
  let prd = "";
  let slice = "";
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  // The orchestrator's environment: its found pair names the PRD worktree's config.
  const envFor = (/** @type {Record<string, string>} */ extra = {}) => {
    const env = { ...process.env, RISA_MACHINE_CONFIG: "", ...extra };
    delete env.RISA_MAIN;
    return env;
  };
  const found = () => {
    const config = join(prd, "risa.json");
    return envFor({ RISA_CONFIG: config, RISA_CONFIG_FOUND: config });
  };
  const run = (/** @type {string} */ cwd, /** @type {string[]} */ args, env = found()) => {
    const r = spawnSync(args[0] ?? "", args.slice(1), { cwd, encoding: "utf8", env });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  // What lib.sh (every risa command's start) leaves in RISA_CONFIG.
  const libConfig = (/** @type {string} */ cwd, env = found()) =>
    run(
      cwd,
      ["bash", "-c", `source "${join(main, "loops/shared/lib.sh")}" && echo "$RISA_CONFIG"`],
      env,
    ).out.trim();
  // The config Node's loader reads there (a project test's loadConfig).
  const nodeConfig = (/** @type {string} */ cwd, env = found()) =>
    run(
      cwd,
      [
        "node",
        "--input-type=module",
        "-e",
        `const { loadConfig } = await import(${JSON.stringify(join(main, "loops/config/config.mjs"))}); console.log(loadConfig().path);`,
      ],
      env,
    ).out.trim();

  beforeAll(() => {
    root = realpathSync(tempDir("slice-config-env-"));
    main = join(root, "main");
    makeRepo(main);
    // The check plan reads the tier data through the core's reader in ci.
    mkdirSync(join(main, "ci"));
    copyFileSync(join(import.meta.dirname, "../ci/tier-data.mjs"), join(main, "ci/tier-data.mjs"));
    prd = join(main, ".loops/x");
    slice = join(main, ".loops/x-1");
    git(main, "worktree", "add", "-q", "-b", "topic/x", prd);
    git(main, "worktree", "add", "-q", "-b", "part/x/1", slice, "topic/x");
    // The slice's config differs: its own check hook.
    writeFileSync(
      join(slice, "slice-check.sh"),
      '#!/usr/bin/env bash\necho "the slice\'s check: $*" | tee -a "${HOOK_MARK:-/dev/null}"\n',
      {
        mode: 0o755,
      },
    );
    const config = JSON.parse(readFileSync(join(slice, "risa.json"), "utf8"));
    config.hooks.check = "./slice-check.sh";
    writeFileSync(join(slice, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
    git(slice, "add", ".");
    git(slice, "commit", "-q", "--no-verify", "-m", "feat: the slice's own check");
  });
  afterAll(() => removeTemp(root));

  it("shared/lib.sh re-finds the slice's own config; in the PRD worktree it keeps the PRD's", () => {
    expect(libConfig(slice)).toBe(join(slice, "risa.json"));
    expect(libConfig(prd)).toBe(join(prd, "risa.json"));
  });

  it("Node's loader reads the slice's config in the slice, the PRD's in the PRD worktree", () => {
    expect(nodeConfig(slice)).toBe(join(slice, "risa.json"));
    expect(nodeConfig(prd)).toBe(join(prd, "risa.json"));
  });

  it("the slice check runs the slice config's check hook, not the PRD's", () => {
    // The slice check is quiet (check-run.sh): the hook's line goes to a mark file too.
    const mark = join(root, "hook-mark");
    const r = run(slice, [process.execPath, join(main, "loops/commands/cli.ts"), "check", "--quick", "t"], {
      ...found(),
      HOOK_MARK: mark,
    });
    expect(readFileSync(mark, "utf8")).toContain("the slice's check: slice");
    expect(r.out).not.toContain("sample check");
    expect(r.status).toBe(0);
  });

  it("a pinned RISA_CONFIG (no found mark) stays, in either worktree", () => {
    const pin = envFor({ RISA_CONFIG: join(prd, "risa.json") });
    expect(libConfig(slice, pin)).toBe(join(prd, "risa.json"));
    expect(nodeConfig(slice, pin)).toBe(join(prd, "risa.json"));
  });
});
