// `risa context` from a headless session's shell (RISA-1191): it carries no
// RISA_SESSION_PID, so the session is found by heartbeat.mjs sessionPidFor's rule,
// RISA_SESSION_ID against the headless record's sessionId. All sessions are fictional,
// in a temp dir; no real record is touched.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";
import { childEnv } from "./test-support/test-env.mjs";

const CONTEXT = new URL("./sessions/context.mjs", import.meta.url).pathname;
// Past any pid the OS hands out, so no real process stands behind it.
const PID = 99_999_998;
const ID = "0f6c1d2e-headless-fixture";

function fixture() {
  const root = testTempDir("context-headless-");
  const sessions = join(root, ".sessions");
  const context = join(root, ".context");
  mkdirSync(sessions);
  mkdirSync(context);
  const started = new Date().toISOString();
  writeFileSync(
    join(sessions, "prd-h.json"),
    JSON.stringify({ pid: PID, kind: "prd", headless: true, sessionId: ID, started }),
  );
  writeFileSync(join(sessions, "prd-t.json"), JSON.stringify({ pid: PID + 1, kind: "prd", started }));
  writeFileSync(join(context, "prd-h.json"), JSON.stringify({ pid: PID, size: 170_000 }));
  writeFileSync(join(context, "prd-t.json"), JSON.stringify({ pid: PID + 1, size: 130_000 }));
  // process.execPath, not a bare "node": the inherited PATH can put a broken node first
  // (RISA-1413: a Homebrew node 16 aborting in dyld on a missing icu4c, status null).
  /** @param {string[]} args @param {Record<string, string>} env */
  const cli = (args, env) =>
    runGroup(process.execPath, [CONTEXT, ...args], {
      cwd: root,
      encoding: "utf8",
      limit: 30,
      env: childEnv({
        PATH: process.env.PATH,
        RISA_CONFIG: process.env.RISA_CONFIG,
        RISA_SESSIONS_DIR: sessions,
        RISA_SESSION_PID: "",
        RISA_SESSION_ID: "",
        ...env,
      }),
    });
  const size = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(context, `${name}.json`), "utf8"));
  return { cli, size };
}

const NOT_IN = "this shell isn't in a session the wrapper started with the context watch";

describe("risa context in a headless session's shell", () => {
  it("prints the size and records a keep by RISA_SESSION_ID", () => {
    const { cli, size } = fixture();
    const asHeadless = { RISA_SESSION_NAME: "prd-h", RISA_SESSION_ID: ID };
    const r = cli([], asHeadless);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("prd-h: 170k over soft (soft 120k, hard 225k)\n");
    const k = cli(["--keep", "landing under way"], asHeadless);
    expect(k.status).toBe(0);
    const record = size("prd-h");
    expect(record.pid).toBe(PID);
    expect(record.size).toBe(170_000);
    expect(record.keep.reason).toBe("landing under way");
    expect(cli([], asHeadless).stdout).toBe(
      "prd-h: 170k over soft, kept: landing under way (soft 120k, hard 225k)\n",
    );
  });

  it("a shell matching no session still gets the message", () => {
    const { cli, size } = fixture();
    for (const env of [
      { RISA_SESSION_NAME: "prd-h", RISA_SESSION_ID: "another-conversation" },
      { RISA_SESSION_NAME: "prd-h" },
      { RISA_SESSION_NAME: "prd-t", RISA_SESSION_ID: ID },
      { RISA_SESSION_NAME: "prd-h", RISA_SESSION_PID: String(PID + 5), RISA_SESSION_ID: ID },
      { RISA_SESSION_NAME: "prd-gone", RISA_SESSION_ID: ID },
    ]) {
      const r = cli([], env);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(NOT_IN);
      const k = cli(["--keep", "x"], env);
      expect(k.status).toBe(1);
      expect(k.stderr).toContain(NOT_IN);
    }
    expect(size("prd-h").keep).toBeUndefined();
  });

  it("a tab session still matches by pid", () => {
    const { cli, size } = fixture();
    const asTab = { RISA_SESSION_NAME: "prd-t", RISA_SESSION_PID: String(PID + 1) };
    expect(cli([], asTab).stdout).toBe("prd-t: 130k over soft (soft 120k, hard 225k)\n");
    expect(cli(["--keep", "mid-merge"], asTab).status).toBe(0);
    expect(size("prd-t")).toMatchObject({ pid: PID + 1, size: 130_000, keep: { reason: "mid-merge" } });
  });
});
