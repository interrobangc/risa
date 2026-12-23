// pnpm prd autostart (fleet/autostart.ts) with a stub systemctl and a temp systemd user
// folder (test-support/autostart-fixture.ts): nothing here touches the real systemd or its
// units.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jobLabel, unitPathOf } from "./autostart.ts";
import { autostartFixture, stub } from "../test-support/autostart-fixture.ts";
import { label as dispatcherLabel } from "../dispatch/dispatcher-service.ts";
import { pathsOf } from "../dispatch/lock-holder.ts";

const HERE = new URL("..", import.meta.url).pathname;

describe("pnpm prd autostart (stub systemctl)", () => {
  let fx, root, units, tools, calls, active, wants, run;
  const service = () => join(units, `${jobLabel()}.service`);
  const timer = () => join(units, `${jobLabel()}.timer`);
  const systemctlCalls = () =>
    (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []).filter((l) =>
      /daemon-reload$/.test(l) ? true : l.includes(jobLabel()),
    );

  beforeAll(() => {
    fx = autostartFixture("systemd", "autostart-systemd-test-");
    ({ root, tools, run, unitDir: units } = fx);
    calls = join(root, "systemctl.log");
    active = join(root, "active");
    wants = join(root, "wants");
    mkdirSync(wants);
    // systemctl: logs each call; enable makes a wants link (and the timer active), disable ends both.
    stub(
      join(root, "sbin"),
      "systemctl",
      `echo "$*" >> "${calls}"
[ "$1" = --user ] || exit 9
for unit; do :; done
case $2 in
  enable) touch "${wants}/$unit"; case $* in *${jobLabel()}.timer*) touch "${active}" ;; esac ;;
  disable) rm -f "${wants}/$unit"; case $* in *${jobLabel()}.timer*) rm -f "${active}" ;; esac ;;
  is-active) case $* in *${jobLabel()}.timer*) [ -f "${active}" ] ;; *) [ -f "${active}.d" ] ;; esac ;;
esac`,
    );
    stub(tools, "pnpm", `touch "${active}.d"`);
  });
  afterAll(() => fx.cleanup());
  beforeEach(() => rmSync(calls, { force: true }));

  it("refuses to run under a test without the temp folder and stub", () => {
    const r = run("status", { RISA_SYSTEMD_USER_DIR: "", VITEST: "true" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/a test must set RISA_SYSTEMD_USER_DIR and RISA_SYSTEMCTL/);
  });

  it("status says it isn't installed before install", () => {
    const r = run("status");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/autostart: not installed/);
  });

  it("install writes the service and timer, starts them and names lingering", () => {
    const r = run("install");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^Installed .*\.service and .*\.timer: the watchdog runs at login/m);
    expect(r.stdout).toMatch(/loginctl enable-linger \$USER keeps it running after logout/);
    expect(r.stdout).not.toMatch(/Automation/);
    const text = readFileSync(service(), "utf8");
    expect(unitPathOf(text)).toBe(`${join(root, "node24")}:${tools}:/usr/bin:/bin:/usr/sbin:/sbin`);
    expect(text).toContain(`ExecStart="${join(HERE, "..", "bin", "risa")}" watchdog`);
    expect(readFileSync(timer(), "utf8")).toContain("OnUnitActiveSec=300s");
    expect(systemctlCalls()).toEqual([
      `--user is-active ${jobLabel()}.timer`,
      "--user daemon-reload",
      `--user enable --now ${jobLabel()}.timer`,
      `--user start --no-block ${jobLabel()}.service`,
    ]);
  });

  it("is idempotent: a second install reloads the same units", () => {
    const before = readFileSync(service(), "utf8");
    const r = run("install");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^Reloaded /);
    expect(readFileSync(service(), "utf8")).toBe(before);
    expect(readdirSync(units).sort()).toEqual(
      [`${jobLabel()}.service`, `${jobLabel()}.timer`, `${dispatcherLabel()}.service`].sort(),
    );
    expect(systemctlCalls()).toEqual([
      `--user is-active ${jobLabel()}.timer`,
      `--user disable --now ${jobLabel()}.timer`,
      `--user stop ${jobLabel()}.service`,
      "--user daemon-reload",
      `--user enable --now ${jobLabel()}.timer`,
      `--user start --no-block ${jobLabel()}.service`,
    ]);
  });

  it("status says it's installed and active; not active is exit 1", () => {
    const r = run("status");
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toMatch(/autostart: installed \(.*\.service, .*\.timer\), active/);
    expect(r.stdout).not.toMatch(/another release/);
    rmSync(active);
    try {
      const s = run("status");
      expect(s.status).toBe(1);
      expect(s.stdout).toMatch(/NOT active/);
    } finally {
      writeFileSync(active, "");
    }
  });

  it("remove disables, stops and deletes both", () => {
    const r = run("remove");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Removed the watchdog's systemd units/);
    expect(readdirSync(units)).toEqual([]);
    expect(existsSync(active)).toBe(false);
    expect(systemctlCalls()).toEqual([
      `--user is-active ${jobLabel()}.timer`,
      `--user disable --now ${jobLabel()}.timer`,
      `--user stop ${jobLabel()}.service`,
      "--user daemon-reload",
      "--user daemon-reload", // the dispatcher service's unit, forgotten
    ]);
    expect(run("remove").stdout).toMatch(/No watchdog systemd units were installed/);
  });

  it("remove unloads installed units that aren't active (a crashed one waiting to restart)", () => {
    expect(run("install").status).toBe(0);
    rmSync(active, { force: true });
    rmSync(`${active}.d`, { force: true });
    rmSync(calls, { force: true });
    const unit = `${dispatcherLabel()}.service`;
    writeFileSync(join(wants, unit), ""); // enabled by the unit's first start, which the pnpm stub skips
    const r = run("remove");
    expect(r.status, r.stderr).toBe(0);
    const log = readFileSync(calls, "utf8").split("\n");
    expect(log).toContain(`--user disable ${unit}`);
    expect(log).toContain(`--user stop ${unit}`);
    expect(log).toContain(`--user disable --now ${jobLabel()}.timer`);
    expect(readdirSync(units)).toEqual([]);
    expect(readdirSync(wants)).toEqual([]);
  });

  it("status takes an inactive dispatcher unit as healthy only when --stop stopped it", () => {
    expect(run("install").status).toBe(0);
    rmSync(`${active}.d`, { force: true });
    const { state } = pathsOf(fx.main, fx.env);
    expect(run("status").status).toBe(1);
    writeFileSync(state, JSON.stringify({ stopped: { by: "--stop" } }));
    try {
      const r = run("status");
      expect(r.status, r.stdout).toBe(0);
    } finally {
      rmSync(state);
    }
  });
});
