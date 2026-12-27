// The courier's unit (courier-unit.ts) on a stub launchctl and systemctl and temp folders: nothing here touches the
// real launchd or systemd.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { TAKE_TIMEOUT_MS } from "../messaging/hub-console.ts";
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

const HUB = "postgres://hub.invalid/risa";
const unit = (over = {}) => ({
  home: "/h/.risa",
  path: "/n/bin:/usr/bin",
  release: "0.9.0",
  tool: "/r/loops",
  ...over,
});

it("the unit runs the release's own courier", () => {
  expect(render("launchd", unit())).toMatch(
    /<string>\/r\/bin\/risa<\/string>\s*<string>courier<\/string>\s*<string>run<\/string>/,
  );
  expect(render("systemd", unit())).toContain('"/r/bin/risa" courier run');
});

/** What the unit's text asks of its host: started again whatever its exit, how soon, the time a stop gets, its logs. */
const asked = {
  launchd: () => {
    const text = render("launchd", unit());
    const value = (/** @type {string} */ key) =>
      new RegExp(`<key>${key}</key>\\s*<(?:(\\w+)/>|\\w+>([^<]*)<)`).exec(text)?.slice(1).find(Boolean);
    return {
      always: value("KeepAlive") === "true" && value("RunAtLoad") === "true",
      again: Number(value("ThrottleInterval")),
      stop: Number(value("ExitTimeOut")),
      logs: [value("StandardOutPath"), value("StandardErrorPath")],
    };
  },
  systemd: () => {
    const lines = render("systemd", unit()).split("\n");
    const value = (/** @type {string} */ key) =>
      lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
    return {
      // With no limit on how often, which would end the restarts.
      always: value("Restart") === "always" && value("StartLimitIntervalSec") === "0",
      again: Number(value("RestartSec")),
      stop: Number(value("TimeoutStopSec")),
      logs: [value("StandardOutput"), value("StandardError")].map((l) => l?.replace(/^append:/, "")),
    };
  },
};
it.each(/** @type {const} */ (["launchd", "systemd"]))(
  "on %s it is started again within seconds of any exit, may settle a take as it stops, and logs in Risa's home",
  (kind) => {
    const { always, again, stop, logs } = asked[kind]();
    expect(always).toBe(true);
    expect(again).toBeGreaterThan(0);
    expect(again).toBeLessThanOrEqual(10);
    expect(stop * 1000).toBeGreaterThan(TAKE_TIMEOUT_MS);
    expect(logs).toEqual(["/h/.risa/courier.log", "/h/.risa/courier.log"]);
  },
);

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
    writeFileSync(join(root, "machine.json"), JSON.stringify({ hub: { url: HUB }, repos: [{ path: main }] }));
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
      RISA_HUB_URL: HUB,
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

  it("isn't installed for a hub that only this shell's variable names, which its unit wouldn't have", () => {
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    expect(ensure({ env: { ...env, RISA_HUB_URL: HUB } })).toEqual({ did: "no-hub" });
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
