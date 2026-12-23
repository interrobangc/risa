// The usage words by the path sessions run, loops/cost/usage.mjs, with plain node: the status line and
// StopFailure hooks, `risa usage` and status's line, against throwaway folders (their front:
// usage-front.ts). Every reading here is made up; nothing reads or writes the real .loops.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_CLAUDE_STATE, childEnv } from "../test-support/test-env.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const USAGE = join(HERE, "..", "cost", "usage.mjs");
const MIN = 60_000;
const sec = (ms) => Math.floor(ms / 1000);
const isoAt = (ms) => new Date(ms).toISOString();

/** A status-line input with the given windows (resets in ms). */
const input = ({ five, week, spend } = {}) => ({
  session_id: "0000-fictional",
  transcript_path: "/nowhere/t.jsonl",
  cwd: "/nowhere",
  model: { id: "claude-test", display_name: "Test" },
  rate_limits: {
    ...(five && { five_hour: { used_percentage: five[0], resets_at: sec(five[1]) } }),
    ...(week && { seven_day: { used_percentage: week[0], resets_at: sec(week[1]) } }),
    ...(spend && { spend_limit: { used_percentage: spend[0], resets_at: sec(spend[1]), ...spend[2] } }),
  },
});

/** A stored reading for SESSION, each window read at AT. */
const reading = (session, at, windows, extra = {}) => ({
  session,
  pid: 99_999_999,
  at: isoAt(at),
  windows: Object.fromEntries(
    Object.entries(windows).map(([k, [percent, reset]]) => [
      k,
      { percent, resetsAt: reset === null ? null : isoAt(reset), at: isoAt(at) },
    ]),
  ),
  ...extra,
});

describe("the usage commands by path", () => {
  let root;
  beforeAll(() => {
    root = realpathSync(tempDir("usage-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const node = (args, { stdin = "", env = {} } = {}) =>
    spawnSync(process.execPath, [USAGE, ...args], {
      input: stdin,
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        RISA_CONFIG: process.env.RISA_CONFIG,
        HOME: root,
        TZ: "UTC",
        ...env,
      }),
    });
  const prd = (args, env) =>
    spawnSync(process.execPath, [join(HERE, "cli.ts"), ...args], {
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC", RISA_USAGE_DIR: "", ...env },
    });
  const fresh = () => {
    const main = mkdtempSync(join(root, "main-"));
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    return {
      dir: join(main, ".loops", ".usage"),
      env: {
        RISA_SESSIONS_DIR: sessions,
        RISA_SESSION_NAME: "prd-a",
        RISA_SESSION_PID: "99999999",
      },
    };
  };
  const files = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);

  it("the status line writes this session's reading and prints its windows", () => {
    const { dir, env } = fresh();
    const now = Date.now();
    const r = node(["statusline"], {
      stdin: JSON.stringify(input({ five: [42, now + 60 * MIN], week: [18, now + 2 * 24 * 60 * MIN] })),
      env,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("5h 42% · 7d 18%\n");
    expect(files(dir)).toEqual(["prd-a.json"]);
    const saved = JSON.parse(readFileSync(join(dir, "prd-a.json"), "utf8"));
    expect(saved).toMatchObject({
      session: "prd-a",
      pid: 99_999_999,
      windows: { fiveHour: { percent: 42 }, sevenDay: { percent: 18 } },
    });
  });

  it("exits 0 on bad input, leaves the last reading whole and no temp file behind", () => {
    const { dir, env } = fresh();
    const now = Date.now();
    expect(
      node(["statusline"], { stdin: JSON.stringify(input({ five: [10, now + 60 * MIN] })), env }).status,
    ).toBe(0);
    const before = readFileSync(join(dir, "prd-a.json"), "utf8");
    for (const bad of ["", "{ half", "[1,2]", "\u0000\u0001"]) {
      const r = node(["statusline"], { stdin: bad, env });
      expect(r.status).toBe(0);
      expect(r.stdout + r.stderr).toBe("");
    }
    expect(readFileSync(join(dir, "prd-a.json"), "utf8")).toBe(before);
    expect(files(dir)).toEqual(["prd-a.json"]);
    // No folder to write to, or none named: still 0 and silent but for its own line.
    expect(node(["statusline"], { stdin: JSON.stringify(input()), env: {} }).status).toBe(0);
    const blocked = join(root, "a-file");
    writeFileSync(blocked, "not a folder\n");
    const r = node(["statusline"], {
      stdin: JSON.stringify(input({ five: [1, now + MIN] })),
      env: { ...env, RISA_USAGE_DIR: join(blocked, "usage") },
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("StopFailure marks a rate-limited session stalled with the last reading's reset, and ignores other failures", () => {
    const { dir, env } = fresh();
    const now = Date.now();
    const reset = sec(now + 90 * MIN) * 1000;
    node(["statusline"], {
      stdin: JSON.stringify(input({ five: [100, reset], week: [30, now + 3 * 24 * 60 * MIN] })),
      env,
    });
    const other = node(["stop-failure"], {
      stdin: JSON.stringify({ hook_event_name: "StopFailure", error: "server_error" }),
      env,
    });
    expect(other.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "prd-a.json"), "utf8")).stalled).toBeUndefined();
    const hit = node(["stop-failure"], {
      stdin: JSON.stringify({
        session_id: "0000-fictional",
        hook_event_name: "StopFailure",
        error: "rate_limit",
      }),
      env,
    });
    expect(hit.status).toBe(0);
    expect(hit.stdout + hit.stderr).toBe("");
    expect(JSON.parse(readFileSync(join(dir, "prd-a.json"), "utf8")).stalled).toMatchObject({
      error: "rate_limit",
      resetsAt: isoAt(reset),
      pid: 99_999_999,
    });
    expect(node(["stop-failure"], { stdin: "garbage", env }).status).toBe(0);
    expect(files(dir)).toEqual(["prd-a.json"]);
  });

  it("pnpm prd usage and status's line show usage, unknown and the reset time", () => {
    const main = mkdtempSync(join(root, "prd-"));
    const usage = join(main, "usage");
    const status = (env) => node(["status"], { env: { RISA_USAGE_DIR: usage, ...env } });
    const none = status();
    expect(none.status).toBe(0);
    expect(none.stdout).toBe("USAGE: unknown (no reading in the last 15m) (pnpm prd usage)\n");

    mkdirSync(usage);
    const now = Date.now();
    const reset = sec(now + 150 * MIN) * 1000;
    writeFileSync(
      join(usage, "prd-a.json"),
      JSON.stringify(reading("prd-a", now - MIN, { fiveHour: [61, reset] })),
    );
    writeFileSync(join(usage, "broken.json"), "{ not json");
    const clockOf = (ms) => isoAt(ms).slice(11, 16);
    const line = status().stdout;
    expect(line).toMatch(
      new RegExp(`^USAGE: 5h 61% \\(resets (\\w{3} )?${clockOf(reset)}, in 2h\\) · read 1m ago`),
    );

    const r = prd(["usage"], { RISA_USAGE_DIR: usage });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^Usage, read 1m ago from 1 session:\n {2}5-hour +61% {2}resets /);
    expect(r.stdout).toContain(`${clockOf(reset)}, in 2h`);
    const json = JSON.parse(prd(["usage", "--json"], { RISA_USAGE_DIR: usage }).stdout);
    expect(json).toMatchObject({ known: true, fiveHour: { percent: 61, resetsAt: reset }, resetsAt: reset });

    // A stale reading reads as unknown, and the stale-age setting is honoured.
    expect(status({ RISA_USAGE_STALE_MIN: "0.5" }).stdout).toBe(
      "USAGE: unknown (no reading in the last 30s) (pnpm prd usage)\n",
    );
    expect(prd(["usage"], { RISA_USAGE_DIR: join(main, "none") }).stdout).toMatch(
      /^Usage: unknown: no current reading/,
    );
  });

  it("the settings files run the status line every minute and the StopFailure hook, both beside the context hook", () => {
    for (const f of ["context-settings.json", "inbox-settings.json"]) {
      const s = JSON.parse(readFileSync(join(HERE, "..", f), "utf8"));
      expect(s.statusLine).toMatchObject({ type: "command", refreshInterval: 60 });
      expect(s.statusLine.command).toContain(
        '"${RISA_CONTEXT_HOOK%/loops/*}/loops/cost/usage.mjs" statusline',
      );
      expect(s.hooks.StopFailure[0].hooks[0].command).toContain('cost/usage.mjs" stop-failure');
    }
    // The command as a shell runs it: the hook's folder found from RISA_CONTEXT_HOOK, silent without it.
    // Hermetic (RISA-1370): the shell's `node` is this test's own, never whichever one the
    // inherited PATH finds first (a broken one prints nothing, as context-link.sh swallows
    // its error); HOME is the temp root; no machine config or Claude state.
    const s = JSON.parse(readFileSync(join(HERE, "..", "context-settings.json"), "utf8"));
    const { dir, env } = fresh();
    const now = Date.now();
    const run = (extra) =>
      spawnSync("bash", ["-c", s.statusLine.command], {
        input: JSON.stringify(input({ five: [5, now + MIN] })),
        encoding: "utf8",
        env: childEnv({
          PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
          HOME: root,
          RISA_CONFIG: process.env.RISA_CONFIG,
          RISA_MACHINE_CONFIG: "",
          RISA_CLAUDE_CONFIG: NO_CLAUDE_STATE,
          ...env,
          ...extra,
        }),
      });
    expect(run({}).stdout).toBe("");
    expect(files(dir)).toEqual([]);
    const r = run({ RISA_CONTEXT_HOOK: join(HERE, "..", "sessions", "context.ts") });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("5h 5%\n");
    expect(files(dir)).toEqual(["prd-a.json"]);
  });
});
