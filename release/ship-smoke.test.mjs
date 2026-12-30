// Risa's smoke hook and the link step (release/ship.ts), on the shared fixture
// (ship-smoke-fixture.mjs): its tags, sample projects and temp HOME. The notify hook's
// tests are in ship-notify.test.mjs. Each case makes one install, on which the hook runs again and
// again, in this process but for one run of it by itself.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { childEnv } from "../loops/test-support/test-env.mjs";
import { inProcess } from "../loops/test-support/in-process.ts";
import { Refusal, installDir, notify, smoke as smokeStep } from "./ship.ts";
import {
  NOISY,
  SHIP_LIMIT,
  VERSION,
  git,
  gitIn,
  home,
  hook,
  hookEnv,
  machine,
  repo,
  root,
  smoke,
} from "./ship-smoke-fixture.mjs";

/** The hook VERB in this process, as hook() runs it in one of its own. */
const here = async (
  /** @type {typeof smokeStep | typeof notify} */ verb,
  /** @type {string} */ version,
  extra = {},
) => {
  const refused = (/** @type {unknown} */ e) => e instanceof Refusal;
  const r = await inProcess(() => verb(version), { env: hookEnv(extra), cwd: repo, refused });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

describe("smoke", () => {
  /** The machine config with ACCOUNTS (and the shipping repo), as JSON. */
  const withAccounts = (/** @type {unknown[]} */ accounts) =>
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }], accounts }));

  it(
    "installs the tag and tries it; run again, reuses the install and passes this machine's account link problems, naming them (RISA-1521); then fails on another machine check failure, and refuses the install at another commit",
    async () => {
      const dir = installDir(VERSION, home);
      const r = smoke(VERSION);
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      // No hub URL here: the migrate step says it skipped (fleet-state-2).
      expect(r.out).toMatch(/^migrate: .*skipped.*\n/);
      expect(r.out.slice(r.out.indexOf("\n") + 1)).toBe(
        `install=${dir}\nlink=ln -sf ${dir}/bin/risa ~/.local/bin/risa\n`,
      );
      expect(gitIn(dir, "rev-parse", "HEAD")).toBe(git("rev-parse", `v${VERSION}^{commit}`));
      expect(existsSync(join(home, ".local"))).toBe(false);

      const main = join(home, ".claude");
      const backup = join(home, ".claude-personal");
      mkdirSync(join(main, "projects", "-x", "memory"), { recursive: true });
      writeFileSync(join(main, "projects", "-x", "memory", "MEMORY.md"), "- a fictional memory\n");
      // A real memory folder where the link goes: a skip, which the machine check fails on.
      mkdirSync(join(backup, "projects", "-x", "memory"), { recursive: true });
      writeFileSync(join(backup, "projects", "-x", "memory", "MEMORY.md"), "- its own fictional memory\n");
      writeFileSync(join(backup, "daemon.log"), "");
      withAccounts([
        { name: "main", dir: main },
        { name: "personal", dir: backup },
      ]);
      const again = await here(smokeStep, VERSION);
      expect(again.err).toBe("");
      expect(again.status).toBe(0);
      expect(again.out).toMatch(new RegExp(`^${dir} .*v${VERSION}\\b.*\n`));
      expect(again.out.endsWith(`\n${r.out}`)).toBe(true);
      const notes = again.out.split("\n").filter((l) => l.startsWith("note: "));
      expect(notes).toEqual([
        expect.stringMatching(
          /^note: .*account links.*accounts: personal: skip +.*\/projects\/-x\/memory: a real folder/,
        ),
      ]);
      expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);

      withAccounts([{ name: "not a name!", dir: main }]);
      const bad = await here(smokeStep, VERSION);
      expect(bad.status).toBe(1);
      expect(bad.err).toMatch(new RegExp(`v${VERSION}\\b(?=.*install\\.ts install)(?=.*exit 2\\b)`));
      expect(bad.out).not.toMatch(/install=|note: /);

      machine(repo);
      gitIn(dir, "checkout", "-q", "--detach", "HEAD~1");
      const moved = await here(smokeStep, VERSION);
      expect(moved.status).toBe(1);
      expect(moved.err).toMatch(new RegExp(`${dir} is at \\w+.*not v${VERSION}\\b`));
      expect(moved.out).not.toMatch(/install=/);
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

  it(
    "names the step when the install's bin/risa --root fails, and shows its cause, not the account link notes before it (RISA-1534)",
    async () => {
      const r = await here(smokeStep, NOISY);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(
        new RegExp(`v${NOISY}\\b(?=.*bin/risa --root)(?=.*exit 3\\b)(?=.*risa: the real cause)`),
      );
      expect(r.err).not.toMatch(/stray-|left alone/);
      expect(r.out).not.toMatch(/install=/);
      git("worktree", "remove", "--force", installDir(NOISY, home));
    },
    SHIP_LIMIT,
  );
});

describe("the link step (RISA-1316)", () => {
  /** HOME's ~/.local/bin/risa, linked to TARGET. */
  const link = (/** @type {string} */ target) => {
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync(target, join(home, ".local", "bin", "risa"));
  };
  /** An older release's install in HOME: its bin/risa and its package.json's version. */
  const older = (/** @type {string} */ version) => {
    const dir = installDir(version, home);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
    return dir;
  };
  const lines = (/** @type {string} */ out) => out.trimEnd().split("\n");

  /** HOME's ~/.local/bin/risa, as the hook's link. */
  const withLink = () => ({ RISA_BIN_LINK: join(home, ".local", "bin", "risa") });

  /**
   * A fake launchd host in ROOT: its LaunchAgents folder, a launchctl that does nothing, and what autostart install needs,
   * with a risa on PATH recording its argv to `calls` (the install starts the dispatcher service: `risa dispatch --restart`, this config's prd command).
   */
  const launchdHost = () => {
    const id = Math.random().toString(36).slice(2);
    const agents = join(root, `agents-${id}`);
    const sbin = join(root, `sbin-${id}`);
    mkdirSync(sbin, { recursive: true });
    writeFileSync(join(sbin, "launchctl"), "#!/bin/sh\ncase $1 in print) exit 1;; esac\nexit 0\n");
    chmodSync(join(sbin, "launchctl"), 0o755);
    const calls = join(root, `risa-calls-${id}`);
    writeFileSync(join(sbin, "risa"), `#!/bin/sh\necho "$*" >> '${calls}'\nexit 0\n`);
    chmodSync(join(sbin, "risa"), 0o755);
    mkdirSync(join(root, `iTerm-${id}.app`), { recursive: true });
    const main = join(root, `job-main-${id}`);
    mkdirSync(join(main, ".loops"), { recursive: true });
    return {
      main,
      file: join(agents, "com.sample-ship.prd-watchdog.plist"),
      calls,
      env: childEnv({
        PATH: `${sbin}:${join(root, "bin")}:${process.env.PATH}`,
        RISA_SERVICES_DIR: join(root, `services-${id}`),
        RISA_HOST_AUTOSTART: "launchd",
        RISA_LAUNCH_AGENTS_DIR: agents,
        RISA_LAUNCHCTL: join(sbin, "launchctl"),
        RISA_HOST_TABS: "iterm",
        RISA_ITERM_APP: join(root, `iTerm-${id}.app`),
        RISA_NODE_BIN: process.execPath,
      }),
    };
  };
  /** A job in HOST's agents folder running TOOL's prd.sh in its main (the install's own plist text). */
  const job = async (/** @type {ReturnType<typeof launchdHost>} */ host, /** @type {string} */ tool) => {
    const { plist } = await import("../loops/fleet/autostart.ts");
    mkdirSync(join(host.file, ".."), { recursive: true });
    writeFileSync(
      host.file,
      plist({ main: host.main, path: "/usr/bin", label: "com.sample-ship.prd-watchdog", tool }),
    );
  };

  it(
    "with --no-link ends with the step to link the shipped install; else relinks an older release's link and says so (RISA-1456), of autostart nothing with no job installed or one on this release, and moves one on an older release to it (RISA-1463); then says nothing",
    async () => {
      const dir = installDir(VERSION, home);
      git("worktree", "add", "-q", "--detach", dir, `v${VERSION}`);
      const old = older("9.9.0");
      const oldLink = () => {
        rmSync(join(home, ".local", "bin", "risa"), { force: true });
        link(join(old, "bin", "risa"));
      };
      const relinked = expect.stringMatching(new RegExp(`^step=relinked\\b.*v9\\.9\\.0.*v${VERSION}$`));
      oldLink();
      const unlinked = await here(notify, VERSION, { ...withLink(), RISA_NO_LINK: "1" });
      expect(unlinked.err).toBe("");
      expect(unlinked.status).toBe(0);
      expect(lines(unlinked.out).at(-1)).toMatch(
        new RegExp(`^step=(?=.*v9\\.9\\.0)(?=.*v${VERSION}\\b).*ln -sf ${dir}/bin/risa ~/\\.local/bin/risa$`),
      );
      // The repo pinned below is named, on its one line.
      expect(lines(unlinked.out).at(-2)).toMatch(
        new RegExp(`^step=(?=.*v${VERSION}\\b)(?=.*\\bsample-old\\b).*v0\\.1\\.0\\b`),
      );

      const host = launchdHost();
      const none = await here(notify, VERSION, { ...withLink(), ...host.env });
      expect(none.err).toBe("");
      expect(none.status).toBe(0);
      expect(lines(none.out).at(-1)).toEqual(relinked);
      expect(none.out).not.toMatch(/autostart/);
      expect(existsSync(host.file)).toBe(false);

      oldLink();
      await job(host, join(old, "loops"));
      const r = hook("notify", VERSION, { ...withLink(), ...host.env });
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      expect(lines(r.out).slice(-2)).toEqual([
        relinked,
        expect.stringMatching(new RegExp(`^step=autostart\\b.*v${VERSION}$`)),
      ]);
      expect(realpathSync(join(home, ".local", "bin", "risa"))).toBe(realpathSync(join(dir, "bin", "risa")));
      const text = readFileSync(host.file, "utf8");
      expect(text).toContain(`<string>${join(dir, "bin", "risa")}</string>`);
      expect(text).not.toContain(`${old}/`);
      expect(text).toMatch(new RegExp(`<key>WorkingDirectory</key>\\s*<string>${host.main}</string>`));
      expect(readFileSync(host.calls, "utf8").trim().split("\n")).toEqual(["dispatch --restart"]);

      // The job is on this release now.
      oldLink();
      const same = await here(notify, VERSION, { ...withLink(), ...host.env });
      expect(same.status).toBe(0);
      expect(lines(same.out).at(-1)).toEqual(relinked);
      expect(same.out).not.toMatch(/autostart/);
      expect(readFileSync(host.file, "utf8")).toBe(text);

      // The link runs the shipped install, and no repo is pinned below it: nothing to say.
      machine(repo, join(root, "current"));
      const linked = await here(notify, VERSION, withLink());
      expect(linked.status).toBe(0);
      expect(linked.out).toBe("");
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );
});
