// Risa's smoke hook and the link step (release/ship.ts), on the shared fixture
// (ship-smoke-fixture.mjs): its tags, sample projects and temp HOME. The notify hook's
// tests are in ship-notify.test.mjs.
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
import { installDir } from "./ship.ts";
import {
  BROKEN,
  NOISY,
  SHIP_LIMIT,
  VERSION,
  git,
  gitIn,
  home,
  hook,
  machine,
  repo,
  root,
  smoke,
} from "./ship-smoke-fixture.mjs";

describe("smoke", () => {
  it(
    "installs the tag, tries it, and reuses the install when run again",
    () => {
      const dir = installDir(VERSION, home);
      const r = smoke(VERSION);
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      // No hub URL here: the migrate step says it skipped (fleet-state-2).
      expect(r.out).toMatch(/^migrate: no hub URL on this machine .*skipped.*\n/);
      expect(r.out.slice(r.out.indexOf("\n") + 1)).toBe(
        `install=${dir}\nlink=ln -sf ${dir}/bin/risa ~/.local/bin/risa\n`,
      );
      expect(gitIn(dir, "rev-parse", "HEAD")).toBe(git("rev-parse", `v${VERSION}^{commit}`));
      expect(existsSync(join(home, ".local"))).toBe(false);

      const again = smoke(VERSION);
      expect(again.status).toBe(0);
      expect(again.out).toBe(`${dir} is already at v${VERSION}: reusing it\n${r.out}`);
      expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    },
    SHIP_LIMIT,
  );

  it(
    "refuses an install at another commit",
    () => {
      const dir = installDir(VERSION, home);
      git("worktree", "add", "-q", "--detach", dir, `v${VERSION}~1`);
      const r = smoke(VERSION);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(new RegExp(`${dir} is at \\w+, not v${VERSION} \\(\\w+\\): move it aside`));
      expect(r.out).not.toMatch(/install=/);
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

  it(
    "names the step when the install's bin/risa --root fails",
    () => {
      const r = smoke(BROKEN);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(`v${BROKEN}'s bin/risa --root failed (exit 3): risa: broken`);
      expect(r.out).not.toMatch(/install=/);
      git("worktree", "remove", "--force", installDir(BROKEN, home));
    },
    SHIP_LIMIT,
  );

  it(
    "shows a failed step's cause, not the account link notes before it (RISA-1534)",
    () => {
      const r = smoke(NOISY);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(`v${NOISY}'s bin/risa --root failed (exit 3): risa: the real cause`);
      expect(r.err).not.toMatch(/stray-|left alone/);
      git("worktree", "remove", "--force", installDir(NOISY, home));
    },
    SHIP_LIMIT,
  );

  /** The machine config with ACCOUNTS (and the shipping repo), as JSON. */
  const withAccounts = (/** @type {unknown[]} */ accounts) =>
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }], accounts }));

  it(
    "passes an install that stops only on this machine's account links, naming the problem (RISA-1521)",
    () => {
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
      const dir = installDir(VERSION, home);
      const r = smoke(VERSION);
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      const notes = r.out.split("\n").filter((l) => l.startsWith("note: "));
      expect(notes).toEqual([
        expect.stringMatching(
          /^note: this machine's account links, not the release's: accounts: personal: skip {2}.*\/projects\/-x\/memory: a real folder, not replaced/,
        ),
      ]);
      expect(r.out).toContain(`install=${dir}\n`);
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

  it(
    "still fails on a machine check failure other than account links",
    () => {
      withAccounts([{ name: "not a name!", dir: join(home, ".claude") }]);
      const r = smoke(VERSION);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(`v${VERSION}'s loops/landing/install.ts install failed (exit 2)`);
      expect(r.out).not.toMatch(/install=|note: /);
      git("worktree", "remove", "--force", installDir(VERSION, home));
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

  it(
    "relinks a link to an older release and ends with the step saying so (RISA-1456)",
    () => {
      expect(smoke(VERSION).status).toBe(0);
      const dir = installDir(VERSION, home);
      link(join(older("9.9.0"), "bin", "risa"));
      const r = hook("notify", VERSION, withLink());
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      expect(lines(r.out).at(-1)).toBe(`step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`);
      expect(realpathSync(join(home, ".local", "bin", "risa"))).toBe(realpathSync(join(dir, "bin", "risa")));
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

  it(
    "with --no-link ends with the step to link the shipped install while the link runs an older one",
    () => {
      expect(smoke(VERSION).status).toBe(0);
      const dir = installDir(VERSION, home);
      link(join(older("9.9.0"), "bin", "risa"));
      const r = hook("notify", VERSION, { ...withLink(), RISA_NO_LINK: "1" });
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      expect(lines(r.out).at(-1)).toBe(
        `step=this machine still runs v9.9.0: ask the user to link v${VERSION}: ln -sf ${dir}/bin/risa ~/.local/bin/risa`,
      );
      // The repo pinned below is named, on its one line.
      expect(lines(r.out).at(-2)).toBe(`step=pinned below v${VERSION}: sample-old (v0.1.0)`);
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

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
    const { plist } = await import("../loops/dispatch/autostart.ts");
    mkdirSync(join(host.file, ".."), { recursive: true });
    writeFileSync(
      host.file,
      plist({ main: host.main, path: "/usr/bin", label: "com.sample-ship.prd-watchdog", tool }),
    );
  };

  it(
    "after a relink, moves an autostart job on an older release to the shipped one (RISA-1463)",
    async () => {
      expect(smoke(VERSION).status).toBe(0);
      const dir = installDir(VERSION, home);
      const old = older("9.9.0");
      link(join(old, "bin", "risa"));
      const host = launchdHost();
      await job(host, join(old, "loops"));
      const r = hook("notify", VERSION, { ...withLink(), ...host.env });
      expect(r.err).toBe("");
      expect(r.status).toBe(0);
      expect(lines(r.out).slice(-2)).toEqual([
        `step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`,
        `step=autostart job now runs v${VERSION}`,
      ]);
      const text = readFileSync(host.file, "utf8");
      expect(text).toContain(`<string>${join(dir, "bin", "risa")}</string>`);
      expect(text).not.toContain(`${old}/`);
      expect(text).toMatch(new RegExp(`<key>WorkingDirectory</key>\\s*<string>${host.main}</string>`));
      expect(readFileSync(host.calls, "utf8").trim().split("\n")).toEqual(["dispatch --restart"]);
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

  it(
    "after a relink, says nothing of autostart with no job installed, and leaves a job on this release alone",
    async () => {
      expect(smoke(VERSION).status).toBe(0);
      const dir = installDir(VERSION, home);
      link(join(older("9.9.0"), "bin", "risa"));
      const host = launchdHost();
      const none = hook("notify", VERSION, { ...withLink(), ...host.env });
      expect(none.err).toBe("");
      expect(none.status).toBe(0);
      expect(lines(none.out).at(-1)).toBe(`step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`);
      expect(none.out).not.toMatch(/autostart/);
      expect(existsSync(host.file)).toBe(false);

      rmSync(join(home, ".local", "bin", "risa"));
      link(join(installDir("9.9.0", home), "bin", "risa"));
      await job(host, join(dir, "loops"));
      const before = readFileSync(host.file, "utf8");
      const same = hook("notify", VERSION, { ...withLink(), ...host.env });
      expect(same.status).toBe(0);
      expect(lines(same.out).at(-1)).toBe(`step=relinked ~/.local/bin/risa: v9.9.0 → v${VERSION}`);
      expect(same.out).not.toMatch(/autostart/);
      expect(readFileSync(host.file, "utf8")).toBe(before);
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );

  it(
    "says nothing of the link once it runs the shipped install",
    () => {
      expect(smoke(VERSION).status).toBe(0);
      const dir = installDir(VERSION, home);
      link(join(dir, "bin", "risa"));
      machine(repo, join(root, "current"));
      const r = hook("notify", VERSION, withLink());
      expect(r.status).toBe(0);
      expect(r.out).toBe("elsewhere=none\n");
      git("worktree", "remove", "--force", dir);
    },
    SHIP_LIMIT,
  );
});
