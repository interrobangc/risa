// A session the release cycle opens never inherits another project's landing folder, and
// the landing folder's readers refuse one (RISA-4216).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { cycleLandings } from "../dispatch/cycle-facts.ts";
import { cycleSessions } from "./release-cycle.ts";
import { writeRecord } from "./record.ts";
import { journalOf, landingDirOf } from "../landing/journal-store.ts";
import { pathsOf } from "../dispatch/state.ts";

/** Two fictional projects' main checkouts, each with a project config, and a release folder. */
const fleet = () => {
  const dir = testTempDir("release-cycle-");
  const project = (/** @type {string} */ name) => {
    const main = join(dir, name);
    mkdirSync(join(main, ".loops", ".landing"), { recursive: true });
    writeFileSync(join(main, "risa.json"), JSON.stringify({ name }));
    return main;
  };
  const root = join(dir, "release");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "2.0.0" }));
  return { alpha: project("alpha"), bravo: project("bravo"), root };
};

describe("a session start never passes another project's landing folder through (RISA-4216)", () => {
  it("opens the cycled session with its own project's landing folder", () => {
    const { alpha, bravo, root } = fleet();
    const sessions = join(alpha, ".loops", ".sessions");
    writeRecord(sessions, "tender", { kind: "tender", pid: 4242, managed: true, release: "1.0.0" });
    /** @type {Record<string, string | undefined>[]} */
    const opened = [];
    const env = {
      RISA_MAIN: alpha,
      RISA_SESSIONS_DIR: sessions,
      RISA_LANDING_DIR: join(bravo, ".loops", ".landing"),
    };
    const acts = cycleSessions({
      main: alpha,
      root,
      env,
      work: { on: true, why: "" },
      live: () => true,
      ...cycleLandings({ main: alpha, env }),
      render: (folder) => (folder === root ? "new prompt" : "old prompt"),
      run: (_cmd, args, { env }) => {
        if (args[0].endsWith("open-session.sh")) opened.push(env);
        return { ok: true, code: 0, out: "", err: "" };
      },
    });
    expect(acts.map((a) => a.action)).toEqual(["cycle"]);
    expect(opened.map((e) => e.RISA_LANDING_DIR)).toEqual([join(alpha, ".loops", ".landing")]);
  });

  it("refuses to read another project's landing folder, and reads its own", () => {
    const { alpha, bravo } = fleet();
    const foreign = { RISA_MAIN: alpha, RISA_LANDING_DIR: join(bravo, ".loops", ".landing") };
    expect(() => landingDirOf(alpha, foreign)).toThrow(Error);
    expect(() => pathsOf(alpha, foreign)).toThrow(Error);
    expect(() => journalOf({ env: foreign, hub: false })).toThrow(Error);
    expect(() => journalOf({ env: foreign, hub: false, root: join(alpha, ".loops") })).toThrow(Error);
    const own = { RISA_MAIN: alpha, RISA_LANDING_DIR: join(alpha, ".loops", ".landing") };
    expect(landingDirOf(alpha, own)).toBe(join(alpha, ".loops", ".landing"));
    expect(journalOf({ env: own, hub: false }).list()).toEqual([]);
  });
});
