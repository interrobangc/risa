// RISA-1310: main_install (lib.sh) keeps a failed install's log at one fixed path in
// the main checkout's git dir, overwritten each run and removed on success, not a
// mktemp file in $TMPDIR per run. The throwaway repo is test-support/land-fixture.mjs's; a stub
// pnpm stands in for the install, failing when INSTALL_FAIL is set.
// ($TMPDIR still gets the config cache, risa-cache-<uid>: only install logs count.)
// Tests ./shared/lib.sh
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { commit, config, git, repo, root, useLandRepo } from "./test-support/land-fixture.mjs";
import { testTempDir } from "./test-support/test-temp.mjs";

useLandRepo();

describe("main_install's log", () => {
  let tmp;
  const logPath = () => join(repo, ".git", "risa-land-install.log");
  const mainInstall = (extra = {}, changed = "pnpm-lock.yaml") =>
    spawnSync(
      "bash",
      [
        "-c",
        'source loops/shared/lib.sh && main_install "$@" || echo "why=$install_why"',
        "_",
        git("rev-parse", "HEAD"),
        changed,
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, TMPDIR: tmp, ...extra },
      },
    );

  beforeEach(() => {
    tmp = testTempDir("land-install-tmp-");
    writeFileSync(
      join(root, "bin", "pnpm"),
      '#!/usr/bin/env bash\necho "run $RUN"\n[[ -z ${INSTALL_FAIL:-} ]] || { echo "lockfile out of date" >&2; exit 1; }\n',
    );
    chmodSync(join(root, "bin", "pnpm"), 0o755);
    commit({ "pnpm-lock.yaml": "lock\n" }, "a lockfile");
  });

  it("two failed installs leave one log in the git dir, named on the failure line, and nothing in $TMPDIR", () => {
    for (const run of ["1", "2"]) {
      const r = mainInstall({ INSTALL_FAIL: "1", RUN: run });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`didn't run: the install failed (its log: ${logPath()})`);
      expect(r.stdout).toContain("why=the install failed");
    }
    expect(readdirSync(join(repo, ".git")).filter((f) => f.includes("install"))).toEqual([
      "risa-land-install.log",
    ]);
    // Overwritten, not appended: only the second run's output.
    const log = readFileSync(logPath(), "utf8");
    expect(log).toContain("run 2");
    expect(log).not.toContain("run 1");
    expect(log).toContain("lockfile out of date");
    expect(readdirSync(tmp).filter((f) => f.includes("install"))).toEqual([]);
  });

  // RISA-1947: RC's `commands.install` is `true`, which exits 0 having installed nothing.
  it("a no-op install says nothing was installed, and stays quiet with no dependency change", () => {
    for (const noop of ["true", ":"]) {
      const raw = JSON.parse(readFileSync(config, "utf8"));
      raw.commands.install = noop;
      const noopConfig = join(dirname(config), `risa-noop-${noop === ":" ? "colon" : noop}.json`);
      writeFileSync(noopConfig, JSON.stringify(raw));
      const r = mainInstall({ RISA_CONFIG: noopConfig });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).not.toContain("installed them in the main checkout");
      expect(r.stdout).toContain(`why=commands.install is \`${noop}\``);
      expect(existsSync(logPath())).toBe(false);
      const quiet = mainInstall({ RISA_CONFIG: noopConfig }, "src/app.js");
      expect(quiet.status, quiet.stderr).toBe(0);
      expect(quiet.stdout).toBe("");
    }
  });

  it("a passing install leaves no log, and removes a failed one's", () => {
    expect(mainInstall({ INSTALL_FAIL: "1" }).stdout).toContain("the install failed");
    expect(existsSync(logPath())).toBe(true);
    const r = mainInstall();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("dependencies changed: installed them in the main checkout");
    expect(r.stdout).not.toContain("why=");
    expect(existsSync(logPath())).toBe(false);
    expect(readdirSync(tmp).filter((f) => f.includes("install"))).toEqual([]);
  });
});
