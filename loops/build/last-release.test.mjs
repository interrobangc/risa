// The last release's hand-off code beside this one's, ./handoff.ts (RISA-5043): a slice in flight across an upgrade is
// started by one and read by the other, and each release's lander reads the other's hand-offs. v0.43.1 is
// the release before these files were cut into modules. Every file here is written by a release's own code
// from fictional input, and read by both.
import { describe, expect, it } from "vitest";
import { besideRelease } from "../test-support/last-release.ts";

const OLD = "v0.43.1";
const NOW = Date.parse("2026-12-23T12:00:00Z");

/** Slice 2 of the topic `shelf`: a worktree with one commit, its headless session's record, and its hook. */
const HEAD = `
  const fs = require("node:fs"), { join } = require("node:path"), { execFileSync } = require("node:child_process");
  const [code, base, ...rest] = process.argv.slice(1);
  const from = (f) => import(join(code, f));
  const sessions = join(base, ".loops", ".sessions"), tree = join(base, ".loops", "shelf-2");
  const git = (...args) => execFileSync("git", ["-C", tree, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], {
    env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-23T10:00:00Z", GIT_COMMITTER_DATE: "2026-12-23T10:00:00Z" } });
  const fresh = () => {
    fs.rmSync(base, { recursive: true, force: true });
    for (const dir of [sessions, tree]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(sessions, "slice-shelf-2.json"), JSON.stringify({ pid: 99999999, kind: "slice", topic: "shelf", headless: true, sessionId: "c1", started: "2026-12-23T10:00:00Z" }));
    git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "feat(shelf): a shelf (slice 2)");
  };
  const file = join(base, ".loops", ".handoffs", "shelf", "2.json");
  const stop = async (text, i) => {
    const { runHandoffHook } = await from("slice-handoff.ts");
    const env = { RISA_SESSION_NAME: "slice-shelf-2", RISA_SESSIONS_DIR: sessions };
    runHandoffHook(JSON.stringify({ session_id: "c1", cwd: tree, last_assistant_message: text }), env, ${NOW} + i * 60000);
    return fs.readFileSync(file, "utf8");
  };
  const reader = async () => from(fs.existsSync(join(code, "../build/handoff.ts")) ? "../build/handoff.ts" : "slice-handoff.ts");
  const read = async () => {
    const h = await reader();
    const v = h.readHandoff(base, "shelf", 2);
    return { v, path: h.handoffPath(base, "shelf", 2), final: h.isFinal(v.text, 2), slice: h.handoffSlice(v.text), of: h.sliceOfName("slice-shelf-2") };
  };
`;

const STOPS = [
  "Still on the brackets.",
  "Hand-off: slice 2\n\nThe shelf is up.",
  "Nothing changed since.\n\n**Hand-off: slice 2 (again).**",
];

describe(`beside ${OLD}`, () => {
  const { run, both } = besideRelease(OLD, HEAD);

  it("writes a slice's hand-off with the same bytes at each stop: not final, final, and over a final one", () => {
    const write = `fresh(); const out = []; for (const [i, text] of JSON.parse(rest[0]).entries()) out.push(await stop(text, i)); return out;`;
    const [before, now] = both(write, JSON.stringify(STOPS));
    expect(now).toEqual(before);
    const [unfinished, first, second] = before.map((/** @type {string} */ f) => JSON.parse(f));
    expect([unfinished.final, first.final, second.final]).toEqual([false, true, true]);
    expect(second.earlier).toEqual([{ at: first.at, text: first.text }]);
  });

  it("reads the hand-off the other release wrote", () => {
    for (const writer of /** @type {const} */ ([0, 1]))
      for (const stops of [STOPS.slice(0, 1), STOPS]) {
        const write = `fresh(); for (const [i, text] of JSON.parse(rest[0]).entries()) await stop(text, i); return JSON.parse(fs.readFileSync(file, "utf8"));`;
        const wrote = run(writer, write, JSON.stringify(stops));
        const [theirs, ours] = both("return read();");
        expect(ours).toEqual(theirs);
        expect(ours.v).toEqual(wrote);
        expect(ours.final).toBe(stops.length > 1);
      }
  });
});
