// pnpm prd autostart (fleet/autostart.ts): the unit text (plist, systemd service and
// timer) and otherRelease. The CLI against a stub launchctl or systemctl is in
// autostart-launchd.test.mjs and autostart-systemd.test.mjs. Nothing here touches the real
// ~/Library/LaunchAgents, launchd, systemd or its units.
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  jobMainOf,
  jobToolOf,
  jobLabel,
  otherRelease,
  otherReleaseLine,
  pathOf,
  plist,
  runsRelease,
  unitPathOf,
  units,
} from "./autostart.ts";
import { jobPath } from "../config/unit-path.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";
const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const HERE = new URL("..", import.meta.url).pathname;

describe("the plist", () => {
  it("runs the tool's own watchdog in the main checkout every five minutes, keeping its children, with the full path", () => {
    const text = plist({
      main: "/Users/someone/repo",
      path: "/n/bin:/t/bin:/usr/bin",
      tool: "/opt/risa/loops",
    });
    expect(text).toMatch(new RegExp(String.raw`<key>Label</key>\s*<string>${escaped(jobLabel())}</string>`));
    expect(text).toMatch(
      /<array>\s*<string>\/opt\/risa\/bin\/risa<\/string>\s*<string>watchdog<\/string>\s*<\/array>/,
    );
    expect(text).toMatch(/<key>AbandonProcessGroup<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>StartInterval<\/key>\s*<integer>300<\/integer>/);
    expect(text).toMatch(/<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
    expect(text).toMatch(/<key>ProcessType<\/key>\s*<string>Standard<\/string>/);
    expect(text).toMatch(/<key>WorkingDirectory<\/key>\s*<string>\/Users\/someone\/repo<\/string>/);
    expect(pathOf(text)).toBe("/n/bin:/t/bin:/usr/bin");
  });
  it("escapes what XML needs", () => {
    expect(pathOf(plist({ main: "/a&b", path: "/x<y>&z" }))).toBe("/x<y>&z");
    expect(plist({ main: "/a&b", path: "/p" })).toContain("<string>/a&amp;b</string>");
  });
  it("puts node's folder first, then each tool's once, then the system's", () => {
    expect(jobPath("/nvm/v24/bin", ["/usr/local/bin", null, "/usr/local/bin", "/opt/gh"])).toBe(
      "/nvm/v24/bin:/usr/local/bin:/opt/gh:/usr/bin:/bin:/usr/sbin:/sbin",
    );
  });
});

describe("the systemd units", () => {
  it("run the tool's own watchdog once in the main checkout, every five minutes after boot, keeping its children", () => {
    const { service, timer } = units({
      main: "/home/someone/my repo",
      path: "/n/bin:/t/bin:/usr/bin",
      tool: "/opt/risa tool/loops",
    });
    const lines = service.split("\n");
    for (const line of [
      "Type=oneshot",
      "WorkingDirectory=/home/someone/my repo",
      "Environment=PATH=/n/bin:/t/bin:/usr/bin",
      'ExecStart="/opt/risa tool/bin/risa" watchdog',
      "KillMode=process",
      "StandardOutput=append:/home/someone/my repo/.loops/.watchdog.log",
      "StandardError=append:/home/someone/my repo/.loops/.watchdog.log",
    ])
      expect(lines).toContain(line);
    expect(unitPathOf(service)).toBe("/n/bin:/t/bin:/usr/bin");
    const t = timer.split("\n");
    for (const line of ["OnStartupSec=30s", "OnUnitActiveSec=300s", "WantedBy=timers.target"])
      expect(t).toContain(line);
  });
  it("quote a PATH with a space and keep % literal", () => {
    const { service } = units({ main: "/m%x", path: "/a b:/c%d", tool: "/t" });
    expect(service).toContain('Environment="PATH=/a b:/c%%d"');
    expect(service).toContain("WorkingDirectory=/m%%x");
    expect(unitPathOf(service)).toBe("/a b:/c%d");
  });
});

describe("otherRelease (RISA-1436): the installed job runs another release's watchdog", () => {
  let root;
  beforeAll(() => {
    root = tempDir("autostart-other-");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  // The unit folders are the env's: nothing calls launchctl or systemctl.
  const launchdEnv = (dir) => ({
    VITEST: "true",
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCH_AGENTS_DIR: dir,
    RISA_LAUNCHCTL: join(root, "no-launchctl"),
  });
  const systemdEnv = (dir) => ({
    VITEST: "true",
    RISA_HOST_AUTOSTART: "systemd",
    RISA_SYSTEMD_USER_DIR: dir,
    RISA_SYSTEMCTL: join(root, "no-systemctl"),
  });

  // The old prd.sh form, as installed jobs hold it, written by hand.
  const oldPlist = (loops) =>
    `<key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${join(loops, "prd.sh")}</string>
    <string>watchdog</string>
  </array>
  <key>StandardOutPath</key>
  <string>${join(root, "main", ".loops", ".watchdog.log")}</string>`;
  const oldService = (loops) => `[Service]\nExecStart=/bin/bash "${join(loops, "prd.sh")}" watchdog\n`;

  it("names another checkout's prd.sh on launchd, and the log's unknown-key error", () => {
    const dir = join(root, "agents");
    const main = join(root, "main");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(main, ".loops"), { recursive: true });
    const env = launchdEnv(dir);
    expect(otherRelease({ env })).toBeNull(); // nothing installed
    writeFileSync(join(dir, `${jobLabel()}.plist`), plist({ main, path: "/usr/bin", tool: HERE }));
    expect(otherRelease({ env })).toBeNull(); // this release's
    const file = join(dir, `${jobLabel()}.plist`);
    writeFileSync(file, oldPlist(HERE));
    expect(otherRelease({ env })).toBeNull(); // this release's, in the old form
    writeFileSync(file, oldPlist("/old/risa-v0.5.0/loops"));
    expect(otherRelease({ env })).toEqual({ file, runs: "/old/risa-v0.5.0/loops/prd.sh", log: null });
    writeFileSync(join(main, ".loops/.watchdog.log"), "watchdog: ok\nhub: unknown key tool.self\n");
    const r = otherRelease({ env });
    expect(r?.log).toBe("hub: unknown key tool.self");
    expect(otherReleaseLine(r, "risa")).toEqual(
      lineWith(
        /^watchdog: /,
        "/old/risa-v0.5.0/loops/prd.sh",
        "hub: unknown key tool.self",
        "risa autostart install",
      ),
    );
  });

  it("says nothing of a newer installed release's job: this process is the old one (RISA-5458)", () => {
    const home = join(root, "home");
    const loopsOf = (v) => join(home, ".risa/releases", v, "loops");
    const dir = join(root, "agents-newer");
    mkdirSync(dir, { recursive: true });
    for (const v of ["v1.9.0", "v1.10.0", "v1.11.0"]) mkdirSync(loopsOf(v), { recursive: true });
    writeFileSync(join(loopsOf("v1.10.0"), "prd.sh"), "");
    writeFileSync(join(dir, `${jobLabel()}.plist`), oldPlist(loopsOf("v1.10.0")));
    const env = { ...launchdEnv(dir), HOME: home };
    expect(otherRelease({ env, tool: loopsOf("v1.9.0") })).toBeNull();
    // The releases folder a link: the process sees its own real path.
    renameSync(join(home, ".risa/releases"), join(root, "kept"));
    symlinkSync(join(root, "kept"), join(home, ".risa/releases"));
    expect(otherRelease({ env, tool: join(root, "kept/v1.9.0/loops") })).toBeNull();
    expect(otherRelease({ env, tool: loopsOf("v1.11.0") })?.runs).toContain("v1.10.0");
    expect(otherRelease({ env })?.runs).toContain("v1.10.0"); // a checkout's code has no release to compare
  });

  it("names another checkout's prd.sh on systemd, and nothing for this release's", () => {
    const dir = join(root, "systemd");
    mkdirSync(dir, { recursive: true });
    const env = systemdEnv(dir);
    expect(otherRelease({ env })).toBeNull();
    const write = (tool) => {
      const u = units({ main: join(root, "main2"), path: "/usr/bin", tool });
      writeFileSync(join(dir, `${jobLabel()}.service`), u.service);
      writeFileSync(join(dir, `${jobLabel()}.timer`), u.timer);
    };
    write(HERE);
    expect(otherRelease({ env })).toBeNull();
    const file = join(dir, `${jobLabel()}.service`);
    writeFileSync(file, oldService(HERE));
    expect(otherRelease({ env })).toBeNull(); // this release's, in the old form
    writeFileSync(file, oldService("/old/risa 50%%/loops"));
    expect(otherRelease({ env })).toMatchObject({ runs: "/old/risa 50%/loops/prd.sh", log: null });
    expect(otherRelease({ env, tool: "/old/risa 50%/loops" })).toBeNull();
  });

  // The bin/risa form, written by hand.
  const risaPlist = (release) =>
    `<key>ProgramArguments</key>
  <array>
    <string>${release}/bin/risa</string>
    <string>--no-pin</string>
    <string>watchdog</string>
  </array>`;
  const risaService = (release) => `[Service]\nExecStart="${release}/bin/risa" --no-pin watchdog\n`;

  it("jobToolOf reads a bin/risa job's entry, unescaped", () => {
    expect(jobToolOf("launchd", risaPlist("/old/a&amp;b"))).toBe("/old/a&b/bin/risa");
    expect(jobToolOf("systemd", risaService("/old/a 50%% $$x"))).toBe("/old/a 50% $x/bin/risa");
  });

  it("runsRelease is true for a bin/risa job of this release, false for another's", () => {
    const release = join(HERE, "..").replace(/\/$/, "");
    for (const [kind, job] of [
      ["launchd", risaPlist],
      ["systemd", risaService],
    ]) {
      expect(runsRelease(kind, job(release))).toBe(true);
      expect(runsRelease(kind, job("/old/risa"))).toBe(false);
      expect(runsRelease(kind, job("/old/a 50%% $$x"), "/old/a 50% $x/loops")).toBe(kind === "systemd");
    }
  });

  it("otherRelease names another release's bin/risa job, and nothing for this one's", () => {
    const dir = join(root, "risa-agents");
    mkdirSync(dir, { recursive: true });
    const env = launchdEnv(dir);
    const file = join(dir, `${jobLabel()}.plist`);
    writeFileSync(file, risaPlist(join(HERE, "..").replace(/\/$/, "")));
    expect(otherRelease({ env })).toBeNull();
    writeFileSync(file, risaPlist("/old/risa-v0.5.0"));
    expect(otherRelease({ env })).toEqual({ file, runs: "/old/risa-v0.5.0/bin/risa", log: null });
  });

  it("a pin-following job (RISA-1785) on an installed release runs this release's whatever release it names, until its launcher is gone; a checkout's compares as before", () => {
    const home = join(root, "pin-home");
    const releases = join(home, ".risa", "releases");
    const at = (/** @type {string} */ tag) => join(releases, tag);
    const launcher = join(at("v0.5.0"), "bin", "risa");
    mkdirSync(join(at("v0.5.0"), "bin"), { recursive: true });
    writeFileSync(launcher, "");
    const checkout = join(root, "pin-checkout");
    mkdirSync(join(checkout, "bin"), { recursive: true });
    writeFileSync(join(checkout, "bin", "risa"), "");
    const gone = join(at("v0.4.0"), "loops");
    const main = join(root, "pin-main");
    mkdirSync(join(main, ".git"), { recursive: true });
    const pin = (/** @type {object} */ config) =>
      writeFileSync(join(main, "risa.json"), JSON.stringify(config));
    pin({ risaVersion: "0.5.0" });
    for (const kind of /** @type {const} */ (["launchd", "systemd"])) {
      const job = (/** @type {string} */ tool) =>
        kind === "launchd" ? plist({ main, path: "/p", tool }) : units({ main, path: "/p", tool }).service;
      expect(jobToolOf(kind, job(join(at("v0.5.0"), "loops")))).toBe(launcher);
      expect(runsRelease(kind, job(join(at("v0.5.0"), "loops")), HERE, home)).toBe(true);
      expect(runsRelease(kind, job(gone), HERE, home)).toBe(false);
      // A checkout's launcher doesn't follow the pin (pinTarget): it is that checkout's watchdog.
      expect(runsRelease(kind, job(join(checkout, "loops")), HERE, home)).toBe(false);
      expect(runsRelease(kind, job(join(checkout, "loops")), join(checkout, "loops"), home)).toBe(true);
      // A project with no pin (or no checkout): the launcher runs its own release.
      pin({});
      expect(runsRelease(kind, job(join(at("v0.5.0"), "loops")), HERE, home)).toBe(false);
      expect(runsRelease(kind, job(join(at("v0.5.0"), "loops")), join(at("v0.5.0"), "loops"), home)).toBe(
        true,
      );
      pin({ risaVersion: "0.5.0" });
      expect(
        runsRelease(
          kind,
          job(join(at("v0.5.0"), "loops")).replaceAll(main, join(root, "nowhere")),
          HERE,
          home,
        ),
      ).toBe(false);
      // The old forms of another release are still another release's.
      expect(
        runsRelease(kind, (kind === "launchd" ? risaPlist : risaService)(at("v0.5.0")), HERE, home),
      ).toBe(false);
    }
    const dir = join(root, "pin-agents");
    mkdirSync(dir, { recursive: true });
    const env = { ...launchdEnv(dir), HOME: home };
    const file = join(dir, `${jobLabel()}.plist`);
    writeFileSync(file, plist({ main, path: "/p", tool: join(at("v0.5.0"), "loops") }));
    expect(otherRelease({ env })).toBeNull();
    pin({});
    expect(otherRelease({ env })).toEqual({ file, runs: launcher, log: null });
    pin({ risaVersion: "0.5.0" });
    writeFileSync(file, plist({ main, path: "/p", tool: join(checkout, "loops") }));
    expect(otherRelease({ env })).toEqual({ file, runs: join(checkout, "bin", "risa"), log: null });
    writeFileSync(file, plist({ main, path: "/p", tool: gone }));
    const r = otherRelease({ env });
    expect(r).toMatchObject({ file, runs: join(at("v0.4.0"), "bin", "risa"), gone: true });
    expect(otherReleaseLine(/** @type {any} */ (r), "risa")).toEqual(
      lineWith(join(at("v0.4.0"), "bin", "risa"), "gone"),
    );
  });

  it("jobMainOf reads the job's project dir back from the plist and the service (RISA-1463)", () => {
    expect(jobMainOf("launchd", plist({ main: "/Users/someone/a&b repo", path: "/usr/bin" }))).toBe(
      "/Users/someone/a&b repo",
    );
    const { service, timer } = units({ main: "/home/someone/my 50% repo", path: "/usr/bin", tool: "/t" });
    expect(jobMainOf("systemd", service)).toBe("/home/someone/my 50% repo");
    expect(jobMainOf("systemd", timer)).toBeNull();
    expect(jobMainOf("launchd", "")).toBeNull();
    expect(jobMainOf("systemd", "[Service]\nType=oneshot\n")).toBeNull();
  });

  it("is nothing when no autostart host can be told", () => {
    expect(otherRelease({ env: { VITEST: "true" } })).toBeNull();
    expect(jobToolOf("launchd", "")).toBeNull();
  });
});
