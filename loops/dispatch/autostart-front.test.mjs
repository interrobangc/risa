// `loops/dispatch/autostart.ts` by its path in a release folder with no installed packages, as an older
// release's install uses it: found, imported for its five readers, and run to write the job. The host is
// a stub launchctl and a temp LaunchAgents folder (test-support/autostart-fixture.ts).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autostartScript } from "../fleet/install.ts";
import { jobLabel } from "../fleet/autostart.ts";
import { autostartFixture, stub } from "../test-support/autostart-fixture.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runShort } from "../test-support/test-temp.mjs";

describe("the front by its path, in a release with no packages", () => {
  /** @type {ReturnType<typeof autostartFixture>} */
  let fx;
  let release = "";
  let script = "";
  const node = (/** @type {string[]} */ ...args) =>
    runShort(process.execPath, args, { encoding: "utf8", env: { ...fx.env, RISA_NO_PIN: "1" }, limit: 60 });

  beforeAll(() => {
    fx = autostartFixture("launchd", "autostart-front-");
    stub(join(fx.root, "sbin"), "launchctl", `[ "$1" != print ]`);
    // The dispatcher's restart, through the project's own command.
    stub(fx.tools, "pnpm", "exit 0");
    release = join(fx.root, "release");
    copyLoops(release, { roots: ["loops/dispatch/autostart.ts"] });
    script = autostartScript(join(release, "loops")) ?? "";
  });
  afterAll(() => fx.cleanup());

  it("is where the installer looks, beside the dispatcher's service an older release looks for", () => {
    expect(script).toBe(join(release, "loops", "dispatch", "autostart.ts"));
    expect(existsSync(join(release, "loops", "dispatch", "dispatcher-service.ts"))).toBe(true);
  });

  it("gives the five readers, which read this release's job and each older form", () => {
    const code = `import(${JSON.stringify(script)}).then((a) => {
      const loops = ${JSON.stringify(join(release, "loops"))};
      const plist = (words) => "<key>ProgramArguments</key><array>" + words.map((w) => "<string>" + w + "</string>").join("") +
        "</array><key>WorkingDirectory</key><string>/p/bakery</string>";
      const bin = loops.replace(/loops$/, "bin/risa");
      const texts = [[bin, "watchdog"], [bin, "--no-pin", "watchdog"], ["/bin/bash", loops + "/prd.sh", "watchdog"]].map(plist);
      const w = a.where(process.env);
      console.log(JSON.stringify({ kind: w.kind, file: w.file, other: a.otherRelease({ env: process.env }),
        jobs: texts.map((t) => [a.jobMainOf(w.kind, t), a.jobToolOf(w.kind, t), a.runsRelease(w.kind, t, loops)]) }));
    });`;
    const r = node("-e", code);
    expect(r.stderr).toBe("");
    const bin = join(release, "bin", "risa");
    expect(JSON.parse(String(r.stdout))).toEqual({
      kind: "launchd",
      file: join(fx.unitDir, `${jobLabel()}.plist`),
      other: null,
      jobs: [
        // Its launcher isn't in this copy, so a pin-following job is not this release's.
        ["/p/bakery", bin, false],
        ["/p/bakery", bin, true],
        ["/p/bakery", join(release, "loops", "prd.sh"), true],
      ],
    });
  });

  it("throws the config's own error as it is imported, and from otherRelease, never reading as no job", () => {
    const bad = join(fx.root, "bad.json");
    writeFileSync(bad, JSON.stringify({ name: "bakery", ovenColour: "blue" }));
    const door = join(release, "loops", "fleet", "door.ts");
    const code = `const said = (e) => String(e.message).includes("ovenColour");
      import(${JSON.stringify(script)}).then(() => "loaded", said).then((front) => {
        let other;
        try { other = require(${JSON.stringify(door)}).otherRelease({ env: process.env }); } catch (e) { other = said(e); }
        console.log(JSON.stringify({ front, other }));
      });`;
    const r = runShort(process.execPath, ["-e", code], {
      encoding: "utf8",
      env: { ...fx.env, RISA_NO_PIN: "1", RISA_CONFIG: bad },
      limit: 60,
    });
    expect(JSON.parse(String(r.stdout) || JSON.stringify(String(r.stderr)))).toEqual({
      front: true,
      other: true,
    });
  });

  it("installs the job when run by that path", () => {
    const r = node(script, "install", "--main", fx.main);
    expect(r.status, String(r.stderr)).toBe(0);
    const job = readFileSync(join(fx.unitDir, `${jobLabel()}.plist`), "utf8");
    expect(job).toContain(`<string>${join(release, "bin", "risa")}</string>`);
    expect(job).toContain(`<string>${fx.main}</string>`);
    expect(existsSync(join(fx.unitDir, `${jobLabel().replace("prd-watchdog", "dispatcher")}.plist`))).toBe(
      true,
    );
  });
});
