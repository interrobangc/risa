// A dispatcher of an older release goes on as this one's in the middle of its run (RISA-5075), as it does on every
// machine when a release is installed: the `risa` link moves, and between two ticks it starts the new code in
// its own place (./run-loop.ts). The older code is unpacked from its tag (last-release.ts).
import { describe, expect, it } from "vitest";
import { besideRelease } from "../test-support/last-release.ts";

/** Its argv: the release's loops/sessions folder, a folder of files both write in, then what the test hands on. */
const HEAD = `
  const { join } = require("node:path");
  const [code, base, ...rest] = process.argv.slice(1);
  const from = (f) => import(join(code, "..", f));
  const fs = require("node:fs");
  /** The first of FILES (under loops/) this release has. */
  const first = (...files) => from(files.find((f) => fs.existsSync(join(code, "..", f))));
  const watchdog = () => first("dispatch/watchdog-facts.ts", "dispatch/watchdog.ts");
  const marks = () => first("dispatch/marks.ts", "dispatch/watchdog.ts");
  const mark = (f) => join(base, ".loops", f);
  const AT = 1767261600; // 2026-01-01T10:00:00Z, in seconds
  Object.assign(process.env, {
    RISA_CLOCK_FILE: join(base, "clock"),
    RISA_BOOT_TIME: String(AT - 300),
    RISA_FREE_GB: "50",
    RISA_HUB_URL: "",
    RISA_RECOVER_BIN: "/usr/bin/false",
    RISA_STATE_TENDER: "off",
    RISA_COURIER: "off",
    // No program there: never a preview unit on this machine's own launchd.
    RISA_TAILSCALE: join(base, "no-tailscale"),
  });
  const fresh = () => {
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(join(base, ".loops", ".sessions"), { recursive: true });
    fs.writeFileSync(join(base, "clock"), String(AT));
  };
`;

/**
 * The dispatcher of the release at ROOT, started on a `risa` link to it that is then moved to NEXT: what it left
 * once it runs that code, and how it ended when stopped.
 */
const REEXEC = `
  const [root, next, state] = rest;
  fresh();
  const bin = join(base, "bin"), link = join(base, "link");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(link, root + "\\n");
  fs.writeFileSync(join(bin, "risa"), '#!/bin/sh\\n[ "$1" = --root ] && exec cat "' + link + '"\\n', { mode: 0o755 });
  const off = ["RISA_KEEP_SESSIONS", "RISA_MESSAGES_WATCH", "RISA_USAGE_WATCH", "RISA_PICKUP_EVERY"];
  const env = { ...process.env, PATH: bin + ":" + process.env.PATH, RISA_MAIN: base, ...Object.fromEntries(off.map((k) => [k, "off"])) };
  delete env.RISA_CLOCK_FILE;
  fs.writeFileSync(mark(".dispatch.json"), state);
  const child = require("node:child_process").spawn(process.execPath, [join(root, "loops/dispatch.mjs"), "--every", "1"], { cwd: base, env, stdio: ["ignore", "ignore", "pipe"] });
  let err = "", gone = null;
  child.stderr.on("data", (d) => (err += d));
  const exited = new Promise((r) => child.on("exit", (c, s) => r((gone = c ?? s))));
  const { lockHolder, pathsOf, readState, stopHolder } = { ...(await from("dispatch.mjs")), ...(await first("dispatch/state.ts")) };
  const p = pathsOf(base, env);
  /** Up on the code at FROM, its lock held. */
  const up = async (from) => {
    const real = fs.realpathSync(from);
    for (let code; (code = readState(p.state).code) || true; await new Promise((r) => setTimeout(r, 50))) {
      if (gone !== null) throw new Error("the dispatcher ended (" + gone + "): " + err);
      if (lockHolder(p.lock) === child.pid && code?.pid === child.pid && code.root && fs.realpathSync(code.root) === real) return code;
    }
  };
  const before = await up(root);
  fs.writeFileSync(link, next + "\\n");
  const after = await up(next);
  const kept = readState(p.state);
  const log = fs.readFileSync(p.log, "utf8");
  const freed = await stopHolder(p, child.pid, "--stop");
  return { freed, code: await exited, every: [before.every, after.every], moved: before.hash !== after.hash, reported: kept.finish?.reported, stopped: kept.stopped, said: log.includes("re-exec'd on new code " + after.hash + " (was " + before.hash + "; pid " + child.pid) };
`;

describe.each(["v0.45.0", "v0.46.8"])("a dispatcher of %s", (tag) => {
  const { both, run } = besideRelease(tag, HEAD);

  it("runs this code once the link moves, its pid, lock, period and state kept", () => {
    const [old, now] = both(`return join(code, "../..");`);
    const state = { finish: { reported: ["pie\tcode\t1"] } };
    expect(run(1, REEXEC, old, now, JSON.stringify(state))).toEqual({
      ...{ freed: true, code: 0, every: [1, 1], moved: true, said: true },
      ...{ reported: state.finish.reported, stopped: null },
    });
  });
});
