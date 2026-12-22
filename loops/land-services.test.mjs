// The landing hook (landing/land.sh restart_services): after a landing, the restart of this
// machine's services that opt in (jobs/service-landed.ts request). The throwaway repo is
// test-support/land-fixture.mjs's; RISA_SERVICES_CONFIG is a temp file here (the fixture's default
// is none) and RISA_SERVICE_LANDED_NO_SPAWN=1 stubs the detached waiter but in the last cases, which
// restart under a stub launchctl; nothing reads the real ~/.risa.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { commit, config, git, repo, root, useLandRepo } from "./test-support/land-fixture.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";

useLandRepo();

describe("the landing hook", () => {
  const HOTFIX = ["hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"];
  const servicesFile = () => join(root, "services.json");
  const board = () => join(root, "notices");
  const landedFile = () => join(repo, ".loops", ".services", "landed.json");
  const notices = () =>
    existsSync(board())
      ? readdirSync(board())
          .filter((f) => /^n\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(board(), f), "utf8")).text)
      : [];
  const run = (args, extra = {}) =>
    spawnSync("bash", ["loops/landing/land.sh", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        RISA_NOTICES_DIR: board(),
        RISA_SERVICES_CONFIG: servicesFile(),
        RISA_SERVICES_DIR: join(root, "services"),
        RISA_SERVICE_LANDED_NO_SPAWN: "1",
        HOME: join(root, "home"),
        ...extra,
      },
    });
  const optIn = (restartOnLand) =>
    writeFileSync(
      servicesFile(),
      JSON.stringify({ repos: [{ path: repo, services: { web: { port: 5175, restartOnLand } } }] }),
    );

  beforeEach(() => {
    const c = JSON.parse(readFileSync(config, "utf8"));
    c.services = { web: { command: "pnpm dev" } };
    writeFileSync(config, JSON.stringify(c, null, 2));
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/c.ts": "3" }, "fix it");
    git("checkout", "-q", "dev");
  });

  it("a local landing with a restartOnLand service writes landed.json with the landed sha", () => {
    optIn(true);
    const r = run(HOTFIX);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const landed = JSON.parse(readFileSync(landedFile(), "utf8"));
    expect(landed.sha).toBe(git("rev-parse", "dev"));
    expect(r.stdout).toContain(`service-landed: restarting web on ${landed.sha.slice(0, 7)}`);
    expect(notices().filter((t) => t.includes("services"))).toEqual([]);
  });

  it("with no services file, writes nothing and says nothing of services", () => {
    const r = run(HOTFIX);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(existsSync(join(repo, ".loops", ".services"))).toBe(false);
    expect(r.stdout + r.stderr).not.toMatch(/service/i);
    expect(notices().filter((t) => t.includes("services"))).toEqual([]);
  });

  it("with a service that doesn't opt in, writes nothing", () => {
    optIn(false);
    const r = run(HOTFIX);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(existsSync(landedFile())).toBe(false);
    expect(r.stdout + r.stderr).not.toMatch(/service/i);
  });

  it("with the main checkout on another branch, writes nothing and a notice names the reason", () => {
    optIn(true);
    // Cut off after the merge, then resumed with the main checkout moved off dev.
    const killed = run(HOTFIX, { RISA_LAND_KILL_AT: "mark" });
    expect(killed.signal, killed.stderr + killed.stdout).toBe("SIGKILL");
    git("checkout", "-q", "feature");
    const r = run(["--resume", "hotfix/throwaway-y"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(existsSync(landedFile())).toBe(false);
    expect(r.stdout).toContain("web not restarted: the main checkout isn't on dev");
    expect(notices().filter((t) => t.includes("services"))).toEqual([
      "services not restarted after the landing: the main checkout isn't on dev",
    ]);
  });

  for (const folder of ["loops/jobs", "loops"])
    it(`restarts the service from the pinned release, its runner in ${folder}, and posts so`, async () => {
      const c = JSON.parse(readFileSync(config, "utf8"));
      writeFileSync(config, JSON.stringify({ ...c, risaVersion: "9.8.7" }, null, 2));
      const runner = join(root, "home", ".risa", "releases", "v9.8.7", folder, "service-run.sh");
      mkdirSync(join(runner, ".."), { recursive: true });
      writeFileSync(runner, "");
      const launchctl = join(root, "launchctl");
      writeFileSync(launchctl, '#!/bin/bash\n[ "$1" != print ]\n');
      chmodSync(launchctl, 0o755);
      optIn(true);
      const r = run(HOTFIX, {
        RISA_SERVICE_LANDED_NO_SPAWN: "",
        RISA_SERVICE_DEBOUNCE_S: "0",
        RISA_HOST_AUTOSTART: "launchd",
        RISA_LAUNCHCTL: launchctl,
        RISA_LAUNCH_AGENTS_DIR: join(root, "agents"),
        RISA_LAUNCHD_SETTLE_MS: "0",
        RISA_NODE_BIN: process.execPath,
      });
      expect(r.status, r.stderr + r.stdout).toBe(0);
      const said = () => notices().filter((t) => t.includes("web"));
      await expect.poll(said, { timeout: scaledWait(20_000) }).not.toEqual([]);
      expect(said()).toEqual([`restarted web on ${git("rev-parse", "dev").slice(0, 7)}`]);
      const [unit] = readdirSync(join(root, "services")).filter((f) => f.endsWith(".plist"));
      expect(readFileSync(join(root, "services", unit), "utf8")).toContain(`<string>${runner}</string>`);
    });
});
