// The last release's hand-off, watch and rerun code beside this one's, ./handoff.ts, ./watch-state.ts and ./redo-log.ts (RISA-5043): a slice in flight across an upgrade is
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
    const { runHandoffHook } = await from(fs.existsSync(join(code, "../build/handoff-write.ts")) ? "../build/handoff-write.ts" : "slice-handoff.ts");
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

  it("watches a slice's size alike: quiet under the soft limit, a reminder past it and past the hard one", () => {
    const act = `
      const { runSliceHook } = await from(fs.existsSync(join(code, "../build/slice-hook.ts")) ? "../build/slice-hook.ts" : "slice-context.ts");
      const { writeCodexSize } = await from(fs.existsSync(join(code, "context-size.ts")) ? "context-size.ts" : "context.ts");
      const out = [];
      for (const cli of ["claude", "codex"]) {
        fresh();
        const record = join(sessions, "slice-shelf-2.json"), transcript = join(base, "s1.jsonl");
        fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, "utf8")), cli, launchId: "l1" }));
        const env = { ...process.env, RISA_SESSION_NAME: "slice-shelf-2", RISA_SESSIONS_DIR: sessions, RISA_SESSION_ID: "l1", RISA_WATCH_START: "off" };
        for (const [i, size] of [170000, 180000, 200000, 310000].entries()) {
          fs.writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { usage: { input_tokens: size, output_tokens: 1 } } }));
          if (cli === "codex") writeCodexSize(sessions, "slice-shelf-2", { pid: 99999999, size });
          const input = { hook_event_name: "PostToolUse", session_id: "c1", cwd: tree, transcript_path: transcript, tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t" + i };
          out.push(runSliceHook(JSON.stringify(input), env, ${NOW} + i * 60000));
        }
        out.push(fs.readFileSync(join(base, ".loops", ".context", "slice-shelf-2.json"), "utf8"));
        out.push(fs.readFileSync(join(base, ".loops", ".heartbeat", "slice-shelf-2", "session.json"), "utf8"));
      }
      return out;`;
    const [before, now] = both(act);
    expect(now).toEqual(before);
    for (const from of [0, 6]) {
      expect([now[from], now[from + 2]]).toEqual(["", ""]);
      expect(now[from + 1]).toContain("soft limit");
      expect(now[from + 3]).toContain("Rotate now");
    }
  });

  /**
   * What each release MAKES, and what each READS of it, in three starts: made[w] is release w's,
   * read[w] the old release's reading of that, then this one's. MAKE starts afresh.
   */
  const crossed = (/** @type {string} */ setup, /** @type {string} */ make, /** @type {string} */ reads) => {
    const own = `const made = await (async () => { ${make} })(); return { made, read: await (async () => { ${reads} })() };`;
    const old = run(0, `${setup} ${own}`);
    const now = run(
      1,
      `${setup} const other = await (async () => { ${reads} })(); return { other, ...(await (async () => { ${own} })()) };`,
    );
    const back = run(0, `${setup} ${reads}`);
    return {
      made: [old.made, now.made],
      read: [
        [old.read, now.other],
        [back, now.read],
      ],
    };
  };

  it("reads the hand-off the other release wrote", () => {
    const { made, read } = crossed(
      `const first = join(base, "first.json"), full = join(base, "full.json"), stops = ${JSON.stringify(STOPS)};`,
      `fresh();
       for (const [i, text] of stops.entries()) { await stop(text, i); if (i === 0) fs.copyFileSync(file, first); }
       fs.copyFileSync(file, full); return [first, full].map((f) => JSON.parse(fs.readFileSync(f, "utf8")));`,
      `const out = []; for (const f of [first, full]) { fs.copyFileSync(f, file); out.push(await read()); } return out;`,
    );
    for (const [writer, [theirs, ours]] of read.entries()) {
      expect(ours).toEqual(theirs);
      expect(ours.map((/** @type {any} */ r) => r.v)).toEqual(made[writer]);
      expect(ours.map((/** @type {any} */ r) => r.final)).toEqual([false, true]);
    }
  });

  // Slice 2 went quiet and was nudged; slice 3's hand-off is to be raised. The old release has the watch
  // in one file, this one in several.
  const WATCH = `
    const cut = fs.existsSync(join(code, "../build/watch-state.ts"));
    const w = Object.assign({}, ...(await Promise.all((cut ? ["state", "decision", "settings"].map((m) => "../build/watch-" + m + ".ts") : ["watch.ts"]).map(from))));
    const dir = join(base, "watch"), at = (min) => new Date(${NOW} - min * 60000).toISOString();
    const slice = (n, extra) => ({ n, name: "shelf-" + n, status: "started", unknown: false, stopped: false, firstAt: at(60), startedAt: at(60),
      lastActivityAt: at(30), lastProgressAt: at(35), running: [], leases: [], dirty: false, risky: null, openAsk: null, ...extra });
    const handoff = { at: at(3), head: "abcdef0", final: true, text: "Hand-off: slice 3" };
    const settings = w.settingsFrom({});
    const pass = (now) => {
      const prev = w.readState(dir, "shelf");
      const d = w.decide({ now, workers: [slice("2"), slice("3", { handoff })], orchestrator: null, marks: w.readMarks(dir, "shelf"), usual: null, settings,
        clockFrom: null, handoffsRaised: prev?.handoffs ?? {}, handoffsUnread: prev?.handoffsUnread ?? {} });
      return { d, state: w.nextState(prev, d, now, null, { raise: w.hasAction(d), idle: { 2: { at: at(9), cpu: { 70: 0.1 } } } }) };
    };
    const files = () => ["state.json", "marks.jsonl"].map((f) => fs.readFileSync(join(dir, "shelf", f), "utf8"));
  `;
  // The command itself: a mark, then a reading of a topic with no worktree, which writes the state.
  const COMMAND = `
    const env = { ...process.env, RISA_SESSIONS_DIR: sessions, RISA_WATCH_DIR: join(base, "watch"), RISA_WATCH_WAKE: "off", RISA_ASKS_DIR: join(base, "asks"), RISA_JOBS_DIR: join(base, "jobs"), RISA_LEASE_ROOT: join(base, "lease"), RISA_BROWSER_LEASES: "" };
    const watch = (...args) => execFileSync(process.execPath, [join(code, fs.existsSync(join(code, "watch.ts")) ? "watch.ts" : "../commands/watch-front.ts"), "shelf", ...args], { env, encoding: "utf8" });
  `;

  it("writes the watch's state with the same bytes, and reads the other's marks and state alike", () => {
    const { made, read } = crossed(
      WATCH,
      `fresh(); w.writeMark(dir, "shelf", { slice: "2", mark: "nudged", at: at(4), until: null, note: "by hand" });
       fs.writeFileSync(join(dir, "shelf", "state.json"), JSON.stringify(pass(${NOW}).state, null, 2) + "\\n"); return files();`,
      `return pass(${NOW} + 600000);`,
    );
    expect(made[1]).toEqual(made[0]);
    expect(JSON.parse(made[0][0])).toMatchObject({ handoffs: { 3: "2026-12-23T11:57:00.000Z" } });
    for (const [theirs, ours] of read) {
      expect(ours).toEqual(theirs);
      expect(ours.d.workers.map((/** @type {any} */ w) => w.action)).toEqual(["restart", "none"]);
    }
  });

  it("marks and reads by its command as the other does, over the other's files", () => {
    const untimed = (/** @type {string} */ text) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T");
    const act = `${COMMAND} const said = [watch("--mark", "2", "left", "--until", "2026-12-24T00:00:00Z", "--note", "by hand"), watch("--json"), watch()];
      return [...said, ...["state.json", "marks.jsonl"].map((f) => fs.readFileSync(join(base, "watch", "shelf", f), "utf8"))];`;
    const alone = both(
      `fresh(); fs.rmSync(join(sessions, "slice-shelf-2.json")); fs.rmSync(tree, { recursive: true }); ${act}`,
    );
    expect(alone[1].map(untimed)).toEqual(alone[0].map(untimed));
    const [theirs, ours] = both(act);
    expect(theirs[4].trim().split("\n")).toHaveLength(2);
    expect(ours[4].trim().split("\n")).toHaveLength(3);
  });

  // Slice 2's second real check failure makes its rerun due; the redo records it, and slice 3 steps up.
  const REDO = `
    const cut = fs.existsSync(join(code, "../build/redo-log.ts"));
    const m = Object.assign({}, ...(await Promise.all((cut ? ["redo-log", "check-failures", "step-up"].map((f) => "../build/" + f + ".ts") : ["slice-redo.ts", "slice-failures.ts", "slice-step-up.ts"]).map(from))));
    const env = { ...process.env, RISA_MAIN: base, RISA_WATCH_DIR: "" }, log = join(base, "check.log");
    const redos = join(base, ".loops", ".watch", "shelf");
    const program = (old, now, ...args) => {
      const name = cut ? "../build/" + now + ".ts" : old + ".ts";
      const r = require("node:child_process").spawnSync(process.execPath, [join(code, name), ...args], { env, cwd: tree, encoding: "utf8" });
      return [r.status, r.stdout, r.stderr];
    };
    const before = () => program("slice-failures", "check-failures", "before-check", tree);
    const models = () => [2, 3].map((n) => program("slice-redo", "redo-log", "model", base, "shelf", String(n)));
    const files = () => Object.fromEntries(fs.readdirSync(redos).sort().map((f) => [f, fs.readFileSync(join(redos, f), "utf8")]));
  `;
  const FAIL = `
    fresh(); fs.mkdirSync(join(tree, "plans"));
    const fields = "Stack: no · Reads: none · Tests: unit · Model: sonnet";
    fs.writeFileSync(join(tree, "plans", "shelf-plan.md"), "# Plan: Shelf\\n\\n## Slice 2: Two\\n\\n" + fields + "\\n\\n## Slice 3: Three\\n\\n" + fields + "\\n");
    git("checkout", "-q", "-b", "slice/shelf/2");
    const failed = (start) => [start, "shelf-2", "slice/shelf/2", "slice", "slice hand-off", 90, 1, 1, 1, 3, 3, 0, "static", "", "", "", "", "", "", ""].join("\\t") + "\\n";
    const said = [];
    for (const at of ["2026-12-23T10:00:00Z", "2026-12-23T11:00:00Z"]) {
      fs.appendFileSync(log, failed(at));
      said.push(program("slice-failures", "check-failures", "after-check", tree, "--log", log));
    }
  `;
  const RECORD = `
    await m.recordRedo(base, "shelf", 2, "check-failed-twice", { env, rows: [{ line: "slice 2", model: "claude-sonnet-5-5", input: 100, output: 10 }] });
    git("checkout", "-q", "-b", "slice/shelf/3");
    const up = program("slice-step-up", "step-up", "the lock is a no-go area");
  `;

  it("says a rerun is due, records it and steps a slice up with the same bytes, but for the time, and acts on what the other release made due and recorded", () => {
    const untimed = (/** @type {string} */ text) => text.replace(/"at":"[^"]+"/g, '"at":"T"');
    const [theirs, ours] = /** @type {const} */ ([0, 1]).map((writer) => {
      const other = writer === 0 ? 1 : 0;
      const failed = run(writer, `${REDO} ${FAIL} return { said, due: before() };`);
      expect(run(other, `${REDO} return before();`)).toEqual(failed.due);
      const read = `[before(), models(), m.readRedos(base, "shelf", env)]`;
      const { up, files, own } = run(
        writer,
        `${REDO} ${RECORD} const own = ${read}; return { up, own, files: files() };`,
      );
      expect(run(other, `${REDO} return ${read};`)).toEqual(own);
      const [after, models] = own;
      return {
        ...failed,
        up,
        after,
        models,
        files: { ...files, "redo.jsonl": untimed(files["redo.jsonl"]) },
      };
    });
    expect(ours).toEqual(theirs);
    expect(Object.keys(ours.files)).toEqual(["brief-3.md", "redo.jsonl", "rerun-due-2"]);
    expect([ours.said[0][1], ours.due[0], ours.after[0]]).toEqual(["", 3, 0]);
    expect(ours.said[1][1]).toContain("rerun on opus");
    expect(ours.up[1]).toContain("rerun on opus");
    expect(ours.models.map((/** @type {any[]} */ r) => r[1].trim())).toEqual(["opus", ""]);
  });
});
