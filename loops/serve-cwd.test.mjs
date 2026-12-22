// `serve` with no name (RISA-1336): run inside a `.loops/<topic>` worktree it
// names that worktree to the serve hook, as `serve <topic>` would; in the main
// checkout the hook still gets no name, and asks which. On a throwaway sample
// repo whose serve hook logs its arguments, and asks as a project's does. Through
// `risa job run` too (RISA-1367): the job runs its command in the caller's cwd, so
// the worktree reaches the hook the same way.
// Tests ./shared/lib.sh through the front door, ./commands/cli.ts serve.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SAMPLE_CONFIG, makeRepo } from "./sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir } from "./test-support/test-temp.mjs";

const {
  RISA_CONFIG: _c,
  RISA_CONFIG_FOUND: _f,
  RISA_MAIN: _m,
  RISA_JOBS_DIR: _d,
  RISA_JOB_ID: _i,
  ...inherited
} = process.env;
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
  // `risa` on PATH: the fixture's command, as an installed one is the project's (job and
  // service, front commands, start their files as bin/risa does; the rest go to the front door).
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "risa"),
    `#!/usr/bin/env bash
if [[ \${1:-} == job ]]; then shift; exec node ${join(main, "loops/commands/job-front.ts")} "$@"; fi
if [[ \${1:-} == service ]]; then shift; exec node ${join(main, "loops/config/service-cli.ts")} "$@"; fi
exec ${process.execPath} ${join(main, "loops/commands/cli.ts")} "$@"
`,
    { mode: 0o755 },
  );
  env = {
    ...inherited,
    PATH: `${bin}:${inherited.PATH}`,
    RISA_MACHINE_CONFIG: "",
    RISA_JOB_POLL_MS: "50",
    SERVE_LOG: log,
  };
});
afterAll(() => removeTemp(tmp));

const serve = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  rmSync(log, { force: true });
  const r = spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "serve", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
  return { status: r.status, stderr: r.stderr, calls: readFileSync(log, "utf8") };
};

/** `risa job run -- risa serve ARGS` from CWD: the job's exit, its log and the hook's calls. */
const jobServe = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  rmSync(log, { force: true });
  const r = spawnSync("risa", ["job", "run", "--label", "serve", "--", "risa", "serve", ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, "utf8") };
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

describe("serve with no name through risa job run (RISA-1367)", () => {
  it("in a .loops/<topic> worktree, the job's serve acts on <topic> and exits 0", () => {
    expect(jobServe(join(main, ".loops/topic"), ["--restart"])).toMatchObject({
      status: 0,
      calls: "serve topic --restart\n",
    });
  });

  it("in the main checkout, the job's serve still asks which", () => {
    const r = jobServe(main, ["--restart"]);
    expect(r.status).not.toBe(0);
    expect(r.calls).toBe("serve --restart\n");
    expect(r.out).toMatch(/which worktree\?/);
  });
});

describe("serve with no serve hook (RISA-1394)", () => {
  let bare;
  beforeAll(() => {
    // The sample config as it is: no hooks.serve.
    bare = join(tmp, "bare");
    makeRepo(bare);
  });

  it.each([["--restart"], ["--stop"]])("serve %s says there's no dev server and exits 0", (arg) => {
    const r = spawnSync(process.execPath, [join(bare, "loops/commands/cli.ts"), "serve", arg], {
      cwd: bare,
      env,
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/No dev server/);
    expect(r.stderr).not.toMatch(/no value for hooks\.serve/);
  });
});

describe("serve with no serve hook names a service the landing restarts (RISA-2741)", () => {
  let svcRepo, servicesFile, svcEnv;
  beforeAll(() => {
    // A config declaring a service, no hooks.serve; a temp services file and a stub
    // launchctl (every service down), so no real ~/.risa or launchd is read.
    const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    delete config.hooks?.serve;
    config.services = { web: { command: "pnpm dev" }, docs: { command: "pnpm docs" } };
    const configFile = join(tmp, "svc-risa.json");
    writeFileSync(configFile, JSON.stringify(config));
    svcRepo = join(tmp, "svc");
    makeRepo(svcRepo, { config: configFile });
    servicesFile = join(tmp, "services.json");
    const launchctl = join(tmp, "launchctl");
    writeFileSync(launchctl, "#!/bin/sh\nexit 113\n");
    chmodSync(launchctl, 0o755);
    svcEnv = {
      ...env,
      RISA_SERVICES_CONFIG: servicesFile,
      RISA_SERVICES_DIR: join(tmp, "services"),
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: join(tmp, "LaunchAgents"),
      RISA_LAUNCHCTL: launchctl,
      RISA_TAILSCALE: join(tmp, "no-tailscale"),
    };
  });
  const optIn = (/** @type {Record<string, any>} */ services) =>
    writeFileSync(servicesFile, JSON.stringify({ repos: [{ path: svcRepo, services }] }));
  const serveBare = () =>
    runGroup(process.execPath, [join(svcRepo, "loops/commands/cli.ts"), "serve", "--restart"], {
      cwd: svcRepo,
      env: svcEnv,
      encoding: "utf8",
      limit: 60,
    });

  it("names the restartOnLand service's landing notice, and the other's restart from main (RISA-3739)", () => {
    optIn({ web: { port: 5175, restartOnLand: true }, docs: { port: 5176 } });
    const r = serveBare();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/No dev server/);
    const lines = r.stdout.split("\n");
    const web = lines.filter((l) => l.startsWith("Service web:"));
    const docs = lines.filter((l) => l.startsWith("Service docs:"));
    expect(web).toHaveLength(1);
    expect(web[0]).toMatch(/restarted web on/);
    expect(web[0]).not.toMatch(/risa service restart/);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toContain("risa service restart docs");
    expect(docs[0]).toContain(svcRepo);
    expect(docs[0]).not.toMatch(/restarted docs on/);
    expect(r.stderr).not.toMatch(/no value for hooks\.serve/);
  });

  it("names a plain service's restart from main, not the landing notice (RISA-3739)", () => {
    optIn({ web: { port: 5175 } });
    const r = serveBare();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/No dev server/);
    expect(r.stdout).toContain("risa service restart web");
    expect(r.stdout).toContain(svcRepo);
    expect(r.stdout).not.toMatch(/restarted web on/);
  });

  it("adds no service line when the services file doesn't parse", () => {
    writeFileSync(servicesFile, "{ not json");
    const r = serveBare();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/No dev server/);
    expect(r.stdout).not.toMatch(/^Service /m);
  });
});
