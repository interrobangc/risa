// A program that sends, picks up or tells a message, or reads a landing's verdict, on a config that doesn't load: one line named
// for the program, and exit 2, before it does anything (message-send.ts, config-or-exit.ts). Every
// program whose load reaches the send is found by its imports, so a new one is held to it too.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const LOOPS = resolve(import.meta.dirname, "..");
const SEND = fileURLToPath(new URL("./message-send.ts", import.meta.url));

/** Those that read the config as they load, before the check: a stack trace and exit 1 (RISA-4978 fixes them). */
const KNOWN = new Set([
  "dispatch.mjs",
  "commands/status-extra.ts",
  "dispatch/lander.ts",
  "dispatch/queue.ts",
  "sessions/tend.ts",
]);
/** Every other program whose load reaches the send, and those that check for themselves: the pickup, the wait's tell, a lost job's follow-up and the landing's reading of a verdict, whose exit land.sh acts on. */
const PROGRAMS = [
  "commands/message-pickup.ts",
  "commands/wait-tell.ts",
  "commands/job-lost.ts",
  "landing/land-skeptic.ts",
  ...readdirSync(LOOPS, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(?:ts|mjs)$/.test(f) && !f.endsWith(".test.mjs") && !KNOWN.has(f))
    .filter((f) => /\bisMain\(import\.meta/.test(readFileSync(join(LOOPS, f), "utf8")))
    .filter((f) => loadedModules(join(LOOPS, f)).has(SEND)),
];

describe("on a config that doesn't load", () => {
  it("every program that sends, picks up or tells stops with one line and exit 2", () => {
    const cwd = testTempDir("broken-config-");
    const config = join(cwd, "risa.json");
    writeFileSync(config, "not a config");
    expect(PROGRAMS).toEqual(expect.arrayContaining(["commands/report.ts", "commands/message-front.ts"]));
    // Four at a time, each run with no arguments in an empty folder, its home there too.
    const one = '"$NODE" "$LOOPS/$0" >"$0.out" 2>"$0.err"; echo $? >"$0.code"';
    const folders = [...new Set(PROGRAMS.map((p) => p.split("/").slice(0, -1).join("/") || "."))];
    const script = `mkdir -p ${folders.join(" ")}\nprintf '%s\\n' ${PROGRAMS.join(" ")} | xargs -P 4 -n 1 bash -c '${one}'`;
    const env = childEnv({
      HOME: cwd,
      RISA_CONFIG: config,
      RISA_HUB_URL: "",
      NODE: process.execPath,
      LOOPS,
    });
    const limit = Math.ceil(scaledWait(60_000) / 1000);
    const run = runGroup("bash", ["-c", script], { cwd, env, encoding: "utf8", limit });
    expect(run.status, String(run.stderr)).toBe(0);
    const read = (/** @type {string} */ f) => readFileSync(join(cwd, f), "utf8");
    for (const program of PROGRAMS) {
      const name = basename(program).replace(/\.\w+$/, "");
      const said = read(`${program}.err`);
      expect(said.trimEnd().split("\n"), program).toEqual([
        expect.stringContaining(`${name}: ${config}: not JSON`),
      ]);
      expect([read(`${program}.code`).trim(), read(`${program}.out`)], program).toEqual(["2", ""]);
    }
  });
});
