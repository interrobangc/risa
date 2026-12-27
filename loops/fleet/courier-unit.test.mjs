// The courier's unit (courier-unit.ts) on a stub launchctl and systemctl and temp folders: nothing here touches the
// real launchd or systemd.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { stub } from "../test-support/autostart-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  COURIER_LABEL,
  courierState,
  ensureCourier,
  render,
  turnCourierOff,
  turnCourierOn,
} from "./courier-unit.ts";

const unit = (over = {}) => ({
  home: "/h/.risa",
  path: "/n/bin:/usr/bin",
  release: "0.9.0",
  tool: "/r/loops",
  ...over,
});

describe("the unit's text", () => {
  it("runs the release's courier, started again 5 seconds after any exit, given time to settle its takes", () => {
    const plist = render("launchd", unit());
    expect(plist).toMatch(
      /<string>\/r\/bin\/risa<\/string>\s*<string>courier<\/string>\s*<string>run<\/string>/,
    );
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>5<\/integer>/);
    expect(plist).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>30<\/integer>/);
    expect(plist).toContain("<string>/h/.risa/courier.log</string>");
    const lines = render("systemd", unit()).split("\n");
    for (const line of [
      'ExecStart="/r/bin/risa" courier run',
      "Restart=always",
      "RestartSec=5",
      "StartLimitIntervalSec=0",
      "TimeoutStopSec=30",
      "StandardOutput=append:/h/.risa/courier.log",
    ])
      expect(lines).toContain(line);
  });
});

describe.each(/** @type {const} */ (["launchd", "systemd"]))("on %s", (kind) => {
  /** @type {any} */
  let env;
  /** @type {string} */
  let root;
  /** @type {string} */
  let main;
  const calls = () => {
    const f = join(root, "calls");
    return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n") : [];
  };
  const changes = () => calls().filter((c) => /\b(bootstrap|bootout|enable|stop|disable)\b/.test(c)).length;
  const crash = () => rmSync(join(root, "up"));
  const ensure = (over = {}) => ensureCourier({ main, env, release: "0.9.0", tool: "/r9/loops", ...over });
  const file = () => String(courierState(env).file);
  beforeEach(() => {
    root = testTempDir("courier-unit");
    main = join(root, "bakery");
    mkdirSync(main);
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    stub(join(root, "node24"), "node", "echo v24.9.0");
    const up = `"${join(root, "up")}"`;
    const log = `echo "$*" >> "${join(root, "calls")}"`;
    stub(
      join(root, "sbin"),
      "launchctl",
      `${log}\ncase $1 in bootstrap) touch ${up};; bootout) rm -f ${up};; print) [ -f ${up} ] && echo "    pid = 4242";; esac`,
    );
    stub(
      join(root, "sbin"),
      "systemctl",
      `${log}\ncase $2 in enable) touch ${up};; stop) rm -f ${up};; is-active) [ -f ${up} ];; show) echo 4242;; esac`,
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
      RISA_HUB_URL: "postgres://hub.invalid/risa",
      RISA_COURIER: "",
    });
  });

  it("is installed when missing, and left alone by its own release and an older one", () => {
    expect(ensure()).toEqual({ did: "started" });
    expect(courierState(env)).toMatchObject({ release: "0.9.0", loaded: true, pid: 4242, off: false });
    expect(file()).toContain(COURIER_LABEL);
    const before = changes();
    expect(ensure()).toEqual({ did: "running" });
    expect(ensure({ release: "0.8.0", tool: "/r8/loops" })).toEqual({ did: "running" });
    expect(changes()).toBe(before);
    expect(readFileSync(file(), "utf8")).toContain("/r9/bin/risa");
  });

  it("is replaced by a newer release, by number and not by text", () => {
    ensure();
    expect(ensure({ release: "0.10.0", tool: "/r10/loops" })).toEqual({ did: "replaced" });
    expect(readFileSync(file(), "utf8")).toContain("/r10/bin/risa");
    expect(courierState(env)).toMatchObject({ release: "0.10.0", loaded: true });
  });

  it("is loaded again when it isn't, as the newer release wrote it", () => {
    ensure();
    crash();
    expect(ensure({ release: "0.8.0", tool: "/r8/loops" })).toEqual({ did: "started" });
    expect(readFileSync(file(), "utf8")).toContain("/r9/bin/risa");
  });

  it("isn't brought back after off, and is after on", () => {
    ensure();
    const at = file();
    turnCourierOff(env);
    expect(existsSync(at)).toBe(false);
    expect(courierState(env)).toMatchObject({ file: null, loaded: false, off: true });
    expect(ensure()).toEqual({ did: "off" });
    expect(turnCourierOn(env).did).toBe("started");
    expect(ensure()).toEqual({ did: "running" });
  });

  it("isn't installed with no hub, for a project the machine doesn't have, or when the environment says off", () => {
    expect(ensure({ env: { ...env, RISA_HUB_URL: "" } })).toEqual({ did: "no-hub" });
    expect(ensure({ main: join(root, "elsewhere") })).toEqual({ did: "not-configured" });
    expect(ensure({ env: { ...env, RISA_COURIER: "off" } })).toEqual({ did: "off" });
    expect(calls()).toEqual([]);
  });

  it("answers a fault, and never throws", () => {
    stub(
      join(root, "sbin"),
      kind === "launchd" ? "launchctl" : "systemctl",
      "echo no such domain >&2; exit 1",
    );
    expect(ensure()).toMatchObject({ did: "failed", message: expect.stringContaining("no such domain") });
  });
});
