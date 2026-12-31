// The preview server's unit (preview-unit.ts) on a stub launchctl, systemctl and Tailscale program and temp folders:
// nothing here touches the real launchd, systemd or Tailscale.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { stub } from "../test-support/autostart-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { courierState } from "./courier-unit.ts";
import { ensurePreview, previewState, turnPreviewOff, turnPreviewOn } from "./preview-unit.ts";

describe.each(/** @type {const} */ (["launchd", "systemd"]))("on %s", (kind) => {
  /** @type {any} */ let env;
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  const ensure = (over = {}) => ensurePreview({ main, env, release: "0.9.0", tool: "/r9/loops", ...over });
  const text = () => readFileSync(String(previewState(env).file), "utf8");
  const touched = () => existsSync(join(root, "calls"));
  beforeEach(() => {
    root = testTempDir("preview-unit");
    main = join(root, "bakery");
    mkdirSync(main);
    // No hub: the previews need none.
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    stub(join(root, "node24"), "node", "echo v24.9.0");
    stub(join(root, "tail net"), "tailscale", "exit 1");
    const up = `"${join(root, "up")}"`;
    const log = `touch "${join(root, "calls")}"`;
    // Up is by label: the courier's unit is another.
    stub(
      join(root, "sbin"),
      "launchctl",
      `${log}\ncase "$*" in *com.risa.courier*) exit 1;; esac\ncase $1 in bootstrap) touch ${up};; bootout) rm -f ${up};; print) [ -f ${up} ] && echo "    pid = 4242";; esac`,
    );
    stub(
      join(root, "sbin"),
      "systemctl",
      `${log}\ncase "$*" in *com.risa.courier*) exit 1;; esac\ncase $2 in enable) touch ${up};; stop) rm -f ${up};; is-active) [ -f ${up} ];; show) echo 4242;; esac`,
    );
    env = childEnv({
      HOME: join(root, "home"),
      PATH: "/usr/bin:/bin",
      RISA_HOST_AUTOSTART: kind,
      RISA_NODE_BIN: join(root, "node24/node"),
      RISA_LAUNCH_AGENTS_DIR: join(root, "agents"),
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_LAUNCHCTL: join(root, "sbin/launchctl"),
      RISA_SYSTEMD_USER_DIR: join(root, "units"),
      RISA_SYSTEMCTL: join(root, "sbin/systemctl"),
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_TAILSCALE: join(root, "tail net/tailscale"),
    });
  });

  it("is installed with no hub, runs its release's server with the Tailscale program found, and is no courier", () => {
    expect(ensure()).toEqual({ did: "started" });
    expect(previewState(env)).toMatchObject({ release: "0.9.0", loaded: true, pid: 4242, off: false });
    expect(text()).toContain("/r9/bin/risa");
    expect(text()).toMatch(/preview(<\/string>\s*<string>| )serve/);
    expect(text()).toContain(join(root, "tail net/tailscale"));
    expect(courierState(env)).toMatchObject({ file: null, loaded: false });
  });

  it("is left alone by its own release and an older one, and replaced by a newer one", () => {
    ensure();
    expect(ensure()).toEqual({ did: "running" });
    expect(ensure({ release: "0.8.0", tool: "/r8/loops" })).toEqual({ did: "running" });
    expect(ensure({ release: "0.10.0", tool: "/r10/loops" })).toEqual({ did: "replaced" });
    expect(text()).toContain("/r10/bin/risa");
  });

  it("is loaded again after a crash", () => {
    ensure();
    rmSync(join(root, "up"));
    expect(ensure()).toEqual({ did: "started" });
    expect(previewState(env).loaded).toBe(true);
  });

  it("is kept away by off until on", () => {
    ensure();
    turnPreviewOff(env);
    expect(previewState(env)).toMatchObject({ file: null, loaded: false, off: true });
    expect(ensure()).toEqual({ did: "off" });
    expect(turnPreviewOn(env).did).toBe("started");
  });

  it("isn't installed with no Tailscale program, or for a project the machine doesn't have", () => {
    expect(ensure({ env: { ...env, RISA_TAILSCALE: join(root, "none") } })).toEqual({ did: "no-tailscale" });
    expect(ensure({ main: join(root, "elsewhere") })).toEqual({ did: "not-configured" });
    expect(touched()).toBe(false);
  });
});
