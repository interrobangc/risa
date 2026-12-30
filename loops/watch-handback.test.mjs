// A subagent slice that ended through SubagentHandback (RISA-1352): the orchestrator's
// context hook, on its SubagentStop, writes the slice's hand-off from the agent's own
// transcript, and `watch --handoff` and `watch --wait` read it as any other. On a
// throwaway .loops (temp sessions, watch and hand-off folders; no real session). One case runs
// the watch's command; the others call what it calls, in this process. All prompt and report
// text is fictional.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { watchSources as sources } from "./commands/watch-sources.ts";
import { runHook } from "./sessions/context.ts";
import { gitInit } from "./test-support/git-init.mjs";
import { adapterFor } from "./providers/door.ts";
import { markSlice, nextReading, readHandoffOut, reading } from "./build/door.ts";
import { readHandoff } from "./build/handoff.ts";
import * as handoff from "./build/handoff-write.ts";
import { testTempDir } from "./test-support/test-temp.mjs";

/** A subagent's run from its transcript's TEXT. @param {string} text */
const runOf = (text) => adapterFor("claude").wrote.agentRun("", text);
/** @param {string} text */
const backgroundOut = (text) => runOf(text).waiting;
/** @param {string} text @param {unknown} last */
const reportOf = (text, last) => handoff.reportOf(runOf(text), last);
/** @param {string} text @param {string} topic */
const subagentSlice = (text, topic) => handoff.subagentSlice(runOf(text), topic);

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPORT = "Hand-off: slice 2\n\nThe widget sorts by name. Check passed; commit abc1234.";

const line = (/** @type {any} */ v) => JSON.stringify(v);
const user = (/** @type {string} */ text) => line({ type: "user", message: { role: "user", content: text } });
const assistant = (/** @type {any[]} */ content) =>
  line({ type: "assistant", message: { role: "assistant", content } });
/** A subagent transcript: the slice prompt, some work, its report through SubagentHandback. */
const handbackTranscript = (
  prompt = 'You are the agent for slice 2 of the "T" PRD.\n\n- Your worktree is …',
  message = REPORT,
) =>
  [
    user(prompt),
    assistant([{ type: "text", text: "Reading the brief." }]),
    assistant([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
    assistant([{ type: "tool_use", id: "t2", name: "SubagentHandback", input: { message } }]),
    line({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "delivered" }] },
    }),
  ].join("\n");

const BRIEF_REPORT = "Hand-off: slice 2 (T-9). The widget sorts by name.\n\n**What was built**\n- …";
/**
 * The failing case (RISA-1352's m281), trimmed from a real transcript: the orchestrator's
 * prompt only points at a brief file; the agent reads it (its result, numbered lines, holds
 * the slice prompt), works, waits on background checks and hands off through
 * SubagentHandback, whose result is a block list.
 */
const briefTranscript = (brief = "/tmp/t-slice-2.txt") =>
  [
    line({
      parentUuid: null,
      isSidechain: true,
      agentId: "a5e6",
      type: "user",
      message: {
        role: "user",
        content: `Your full brief is in the file ${brief}. Read it first (with the Read tool) and follow it exactly; it is your prompt from the orchestrator of the T PRD.`,
      },
    }),
    line({
      isSidechain: true,
      agentId: "a5e6",
      attachment: { type: "deferred_tools_delta" },
      type: "attachment",
    }),
    line({
      type: "user",
      isMeta: true,
      message: {
        role: "user",
        content:
          "<system-reminder>\nYour final report is delivered through SubagentHandback.\n</system-reminder>",
      },
    }),
    line({ type: "data-flow-records", v: 1, agentId: "a5e6", records: [] }),
    ...toolCall(
      "r1",
      "Read",
      { file_path: brief },
      '1\tYou are the agent for slice 2 of the "T" PRD.\n2\t\n3\t- Your worktree is /m/.loops/T-2, on branch slice/T/2 (from prd/T).',
    ),
    ...toolCall(
      "r2",
      "Bash",
      { command: "risa job run --label check -- risa check", run_in_background: true },
      "Command running in background with ID: bchk1. Output is being written to: /tmp/x.output.",
    ),
    line({
      agentId: "a5e6",
      attachment: {
        type: "queued_command",
        prompt:
          "<task-notification>\n<task-id>bchk1</task-id>\n<status>completed</status>\n</task-notification>",
        commandMode: "task-notification",
      },
    }),
    line({ type: "api-request", agentId: "a5e6", params: { model: "x" } }),
    assistant([{ type: "tool_use", id: "r3", name: "SubagentHandback", input: { message: BRIEF_REPORT } }]),
    line({
      type: "user",
      message: {
        role: "user",
        content: [
          { tool_use_id: "r3", type: "tool_result", content: [{ type: "text", text: '{"success":true}' }] },
        ],
      },
      toolUseResult: { success: true, message: "Report delivered to your caller." },
    }),
  ].join("\n");

describe("the report and slice of a subagent transcript", () => {
  it("reads the slice from the brief file a pointer prompt names, once the agent reads it (m281)", () => {
    expect(subagentSlice(briefTranscript(), "T")).toBe(2);
    expect(reportOf(briefTranscript(), "")).toEqual({ text: BRIEF_REPORT, via: "handback" });
    expect(subagentSlice(briefTranscript(), "U")).toBeNull();
    // A Read of some other file than the one the prompt names doesn't count.
    expect(
      subagentSlice(
        briefTranscript().replace('"file_path":"/tmp/t-slice-2.txt"', '"file_path":"/tmp/other.txt"'),
        "T",
      ),
    ).toBeNull();
  });

  it("reads the SubagentHandback message over any assistant text", () => {
    expect(reportOf(handbackTranscript(), "")).toEqual({ text: REPORT, via: "handback" });
    expect(reportOf(handbackTranscript(), "Some last words.")).toEqual({ text: REPORT, via: "handback" });
  });

  it("falls back to the hook's last message, then the last assistant text", () => {
    const plain = [user("x"), assistant([{ type: "text", text: "Done; all green." }])].join("\n");
    expect(reportOf(plain, "Final words.")).toEqual({ text: "Final words.", via: "text" });
    expect(reportOf(plain, "")).toEqual({ text: "Done; all green.", via: "text" });
    expect(reportOf(user("x"), "")).toBeNull();
  });

  it("reads a hand-written slice prompt with the topic unquoted and its worktree in brackets (m223)", () => {
    const prompt =
      "Read the file /tmp/t-slice17.txt and follow it exactly: it is your full brief as the agent for slice 17 of the T-urgent PRD (worktree /m/.loops/T-urgent-17).";
    expect(subagentSlice(handbackTranscript(prompt), "T-urgent")).toBe(17);
    expect(
      subagentSlice(handbackTranscript(prompt.replace(/agent for slice 17 of/, "agent of")), "T-urgent"),
    ).toBe(17);
    expect(subagentSlice(handbackTranscript(prompt), "T")).toBeNull();
  });

  it("a SubagentHandback followed by more work (a resumed agent's) is stale: the text after it is the report", () => {
    const resumed = [
      handbackTranscript(),
      user("Fix request: the check failed."),
      assistant([{ type: "text", text: "Still fixing." }]),
    ].join("\n");
    expect(reportOf(resumed, "")).toEqual({ text: "Still fixing.", via: "text" });
  });

  it("finds the slice from the prompt, its worktree or the prompt command, never another topic's", () => {
    expect(subagentSlice(handbackTranscript(), "T")).toBe(2);
    expect(
      subagentSlice(handbackTranscript("Your worktree is /m/.loops/T-7, on branch slice/T/7."), "T"),
    ).toBe(7);
    expect(subagentSlice(handbackTranscript("Your brief is `risa prompt slice T 12`."), "T")).toBe(12);
    expect(subagentSlice(handbackTranscript(), "U")).toBeNull();
    expect(subagentSlice(handbackTranscript("Review the diff of T."), "T")).toBeNull();
  });
});

/** A tool call and its result, as the transcript records them. */
const toolCall = (
  /** @type {string} */ id,
  /** @type {string} */ name,
  /** @type {any} */ input,
  /** @type {string} */ result,
) => [
  assistant([{ type: "tool_use", id, name, input }]),
  line({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] },
  }),
];
/** A background task's end, as a queued command's attachment or a user message. */
const notice = (/** @type {string} */ task, status = "completed", asAttachment = true) => {
  const prompt = `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>done</summary>\n</task-notification>`;
  return asAttachment
    ? line({ type: "attachment", attachment: { type: "queued_command", prompt } })
    : user(`[SYSTEM NOTIFICATION - NOT USER INPUT]\n${prompt}`);
};
const INTERIM = "The full unit run is still going. I'll wait for its notification.";
/** Slice 2's agent, stopped to wait on its background unit run (RISA-1411, m222). */
const interimTranscript = () =>
  [
    user('You are the agent for slice 2 of the "T" PRD.'),
    ...toolCall(
      "t1",
      "Bash",
      { command: "pnpm test", run_in_background: true },
      "Command running in background with ID: bunit1. Output is being written to: /tmp/x.output.",
    ),
    ...toolCall("t2", "Monitor", { command: "until …" }, "Monitor started (task bmon2, expires in 30m)."),
    ...toolCall(
      "t3",
      "Bash",
      { command: "risa job wait x" },
      "Command was moved to the background (ID: bwait3) after running for 180s.",
    ),
    notice("bwait3", "completed", false),
    assistant([{ type: "text", text: INTERIM }]),
  ].join("\n");

describe("background work still out", () => {
  it("counts each started task until its notification or TaskStop", () => {
    expect(backgroundOut(interimTranscript()).sort()).toEqual(["bmon2", "bunit1"]);
    const ended = [
      interimTranscript(),
      notice("bunit1", "failed"),
      assistant([{ type: "tool_use", id: "t4", name: "TaskStop", input: { task_id: "bmon2" } }]),
    ].join("\n");
    expect(backgroundOut(ended)).toEqual([]);
    const agent = toolCall(
      "t5",
      "Agent",
      { prompt: "x", run_in_background: true },
      "Async agent launched successfully.\nagentId: a1f2 (internal ID)",
    );
    expect(backgroundOut(agent.join("\n"))).toEqual(["a1f2"]);
    // A tool result that only quotes a start (a grep's output) starts nothing.
    expect(
      backgroundOut(
        toolCall("t6", "Bash", { command: "grep" }, "log: Command running in background with ID: bz").join(
          "\n",
        ),
      ),
    ).toEqual([]);
  });
});

/**
 * A throwaway .loops: slice T-2's worktree with one commit on slice/T/2 (and prd/T at
 * its base when BASE), the orchestrator's record, its subagent's transcript file, the
 * orchestrator's SubagentStop on it and `watch T`. SHAPE `remerged`: prd/T at the base,
 * the slice's commit merged into it, then a fix commit; `stacked`: slice/T/2 cut from
 * slice/T/1's tip after slice/T/1 merged into prd/T, with one commit of its own.
 */
function fixture(base = false, /** @type {"" | "remerged" | "stacked"} */ shape = "") {
  const root = realpathSync(testTempDir("watch-handback-"));
  const main = join(root, "main");
  const loops = join(main, ".loops");
  const sessions = join(loops, ".sessions");
  mkdirSync(sessions, { recursive: true });
  const tree = join(loops, "T-2");
  gitInit(["-q", "-b", shape === "stacked" ? "slice/T/1" : "slice/T/2", tree]);
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync("git", ["-C", tree, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args], {
      encoding: "utf8",
    }).stdout.trim();
  const commit = (/** @type {string} */ m) => git("commit", "-q", "--allow-empty", "-m", m);
  /** HEAD merged into prd/T, as a landing's --no-ff merge commit. */
  const land = () => {
    const tip = git("commit-tree", "HEAD^{tree}", "-p", "prd/T", "-p", "HEAD", "-m", "feat(T): merge");
    git("update-ref", "refs/heads/prd/T", tip);
  };
  commit("chore(T): base");
  if (base || shape) git("branch", "prd/T");
  if (shape === "stacked") {
    commit("feat(T): slice 1");
    land();
    git("checkout", "-q", "-b", "slice/T/2");
  }
  if (!base) commit("feat(T): sort the widget");
  if (shape === "remerged") {
    land();
    commit("fix(T): sort case-blind");
  }
  const head = spawnSync("git", ["-C", tree, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(sessions, "prd-T.json"), JSON.stringify({ kind: "prd", topic: "T", pid: 4242 }));
  const parent = join(root, "projects", "orch.jsonl");
  const agentFile = join(root, "projects", "orch", "subagents", "agent-a1b2.jsonl");
  mkdirSync(join(root, "projects", "orch", "subagents"), { recursive: true });
  writeFileSync(parent, "");
  const hookEnv = { RISA_SESSION_NAME: "prd-T", RISA_SESSIONS_DIR: sessions, RISA_SESSION_PID: "4242" };
  /** The agent's transcript is TRANSCRIPT, and it stops (its last message LAST). */
  const stop = (/** @type {string} */ transcript, last = "") => {
    writeFileSync(agentFile, `${transcript}\n`);
    runHook(
      JSON.stringify({
        hook_event_name: "SubagentStop",
        session_id: "orch",
        transcript_path: parent,
        agent_transcript_path: agentFile,
        agent_id: "a1b2",
        agent_type: "general-purpose",
        cwd: main,
        last_assistant_message: last,
      }),
      hookEnv,
    );
  };
  const env = {
    ...process.env,
    RISA_SESSIONS_DIR: sessions,
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_LEASE_ROOT: join(root, "lease"),
    RISA_BROWSER_LEASES: "",
    RISA_RUN_LOG: join(root, "none.jsonl"),
    RISA_CHECK_LOG: join(root, "none.log"),
    RISA_WATCH_POLL: "1",
    RISA_WATCH_WAKE: "off",
  };
  /** The command itself. */
  const watch = (/** @type {string[]} */ ...args) =>
    spawnSync("node", [join(HERE, "commands", "watch-front.ts"), "T", ...args], { encoding: "utf8", env });
  const ask = { topic: "T", env, sources };
  /** Each worker's name and action once there is one to act on, or null at the end of the wait, SECS from now. */
  const wait = async (secs = 30) =>
    (await nextReading({ ...ask, timeout: secs }))?.workers.map((w) => [w.name, w.action]) ?? null;
  /** Each worker's action now. */
  const actions = async () => (await reading(ask)).workers.map((w) => w.action);
  /** What an act of the watch prints, SAID and what it does after printing it (read-by marks), as the command. */
  const done = async (/** @type {Awaited<ReturnType<typeof readHandoffOut>>} */ said) => {
    let out = said.out;
    while (said.after) out += (said = said.after()).out;
    expect(said.exit).toBe(0);
    return out;
  };
  /** What `--handoff 2` prints. */
  const shown = async () => done(await readHandoffOut("T", "2", env));
  const tick = () => new Promise((r) => setTimeout(r, 2));
  /** A mark, at a time of its own: not that of what came before it, nor of what comes after. */
  const mark = async (/** @type {string} */ word) => {
    await tick();
    const said = await done(await markSlice("T", ["2", word], {}, env));
    await tick();
    return said;
  };
  /**
   * A final hand-off with no line of its own, as an older release inferred one from commits
   * (RISA-2645/2666): written straight to the file, its first final's time kept.
   */
  const lineless = (/** @type {string} */ text) => {
    const old = readHandoff(main, "T", 2);
    const at = new Date().toISOString();
    const firstFinalAt = old?.firstFinalAt ?? (old?.final === true ? old.at : at);
    const file = join(main, ".loops", ".handoffs", "T", "2.json");
    mkdirSync(join(main, ".loops", ".handoffs", "T"), { recursive: true });
    const body = { at, head, sessionId: "a1b2", text, final: true, via: "text", firstFinalAt };
    writeFileSync(file, JSON.stringify(body));
  };
  /** A commit on the slice's branch and a check result (a `*-checked` marker) for it. */
  const commitAndCheck = () => {
    commit("feat(T): more");
    writeFileSync(join(git("rev-parse", "--absolute-git-dir"), "fixture-checked"), git("rev-parse", "HEAD"));
  };
  return { main, tree, head, stop, watch, wait, actions, shown, mark, lineless, commitAndCheck };
}

describe("watch on a slice that ended through SubagentHandback", () => {
  const HANDED = [["T-2", "handoff"]];

  it("the SubagentStop writes the final hand-off; --wait returns handoff, --handoff prints it", () => {
    const { main, head, stop, watch } = fixture();
    stop(handbackTranscript());
    expect(readHandoff(main, "T", 2)).toMatchObject({ final: true, text: REPORT, head, via: "handback" });
    const woke = watch("--wait", "--json", "--timeout", "30");
    expect(woke.status).toBe(0);
    expect(JSON.parse(woke.stdout).workers).toEqual([
      expect.objectContaining({ name: "T-2", action: "handoff" }),
    ]);
    const shown = watch("--handoff", "2");
    expect(shown.status).toBe(0);
    expect(shown.stdout).toMatch(/^hand-off of T-2\n/);
    expect(shown.stdout).not.toContain("not final");
    expect(shown.stdout).toContain(`head: ${head}`);
    expect(shown.stdout).toContain(REPORT);
  });

  it("an agent whose prompt points at a brief file (m281) hands off the same", async () => {
    const { main, head, stop, wait, shown } = fixture();
    stop(briefTranscript());
    expect(readHandoff(main, "T", 2)).toMatchObject({
      final: true,
      text: BRIEF_REPORT,
      head,
      via: "handback",
    });
    expect(await wait()).toEqual(HANDED);
    const said = await shown();
    expect(said).not.toContain("not final");
    expect(said).toContain("Hand-off: slice 2 (T-9).");
  });

  it("a hand-written prompt's agent (m223) hands off the same", () => {
    const { main, stop } = fixture();
    stop(
      handbackTranscript(
        "Read /tmp/t2.txt: you are the agent for slice 2 of the T PRD (worktree /m/.loops/T-2).",
      ),
    );
    expect(readHandoff(main, "T", 2)).toMatchObject({ final: true, text: REPORT, via: "handback" });
  });

  it("an interim stop with background work out isn't a hand-off; the SubagentHandback after it is", async () => {
    const { main, stop, wait, actions, shown } = fixture();
    stop(interimTranscript(), INTERIM);
    expect(readHandoff(main, "T", 2)).toMatchObject({ final: false, text: INTERIM, via: "text" });
    const now = await actions();
    expect(now).toHaveLength(1);
    expect(now).not.toContain("handoff");
    expect(await shown()).toContain("not final");
    // Its notifications come in and it hands off.
    const done = [
      interimTranscript(),
      notice("bunit1"),
      notice("bmon2"),
      ...toolCall("t9", "SubagentHandback", { message: REPORT }, "Report delivered to your caller."),
    ].join("\n");
    stop(done);
    expect(readHandoff(main, "T", 2)).toMatchObject({ final: true, text: REPORT, via: "handback" });
    expect(await wait()).toEqual(HANDED);
  });

  it("a text stop is final only with its Hand-off line, never by a commit or a check result (RISA-1484)", () => {
    const quiet = [
      user('You are the agent for slice 2 of the "T" PRD.'),
      assistant([{ type: "text", text: "READY FOR UPLOAD" }]),
    ].join("\n");
    // RISA-3560: nothing committed past prd/T, a check result in.
    const f = fixture(true);
    const gitDir = spawnSync("git", ["-C", f.tree, "rev-parse", "--absolute-git-dir"], {
      encoding: "utf8",
    }).stdout.trim();
    writeFileSync(join(gitDir, "fixture-checked"), f.head);
    f.stop(quiet);
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: false, text: "READY FOR UPLOAD" });
    f.stop(quiet.replace("READY FOR UPLOAD", "Hand-off: slice 2\\n\\nNothing to change."));
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: true });
    // A later interim stop never hides a final hand-off newer than the last commit.
    f.stop(interimTranscript(), INTERIM);
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: true });
  });

  it("a stall skeptic's SubagentHandback verdict, briefed with the slice's worktree, is no hand-off (RISA-1748)", async () => {
    const f = fixture();
    f.stop(handbackTranscript("Stall check. The slice's worktree is /m/.loops/T-2.", "leave"));
    expect(readHandoff(f.main, "T", 2)).toBeNull();
    expect(await f.wait(0.05)).toBeNull();
  });

  it("a slice agent's helper naming its worktree writes nothing, past a commit and a check (RISA-1953)", () => {
    const f = fixture(true);
    f.commitAndCheck();
    f.stop(
      [
        user("Audit the diff. Your worktree is /m/.loops/T-2."),
        assistant([{ type: "text", text: "Audit: clean." }]),
      ].join("\n"),
    );
    expect(readHandoff(f.main, "T", 2)).toBeNull();
  });

  it("the slice's own proposal through SubagentHandback isn't final; its Hand-off line is (RISA-1484)", async () => {
    const f = fixture();
    f.stop(handbackTranscript(undefined, "PROPOSAL, not the hand-off: split the widget?"));
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: false, via: "handback" });
    expect(await f.wait(0.05)).toBeNull();
    f.stop(handbackTranscript());
    expect(await f.wait()).toEqual(HANDED);
  });

  it("a hand-written prompt the regexes miss takes its slice from its Hand-off line, for its own topic only (RISA-3186)", () => {
    const f = fixture();
    const report = "Hand-off: slice 302\n\nDone.";
    f.stop(handbackTranscript("Work in the worktree at /m/.loops/T-302 on the widget.", report));
    expect(readHandoff(f.main, "T", 302)).toMatchObject({ final: true, text: report });
    const g = fixture();
    g.stop(handbackTranscript("Work in the worktree at /m/.loops/U-302 on the widget.", report));
    expect(readHandoff(g.main, "T", 302)).toBeNull();
  });

  it("a second final hand-off of the same head keeps the first; --handoff prints both, newer first (RISA-3010)", async () => {
    const f = fixture();
    f.stop(handbackTranscript());
    const again = "Hand-off: slice 2\n\nNothing has changed since my hand-off above.";
    f.stop(handbackTranscript(undefined, again));
    const shown = await f.shown();
    const newer = shown.indexOf("Nothing has changed");
    const older = shown.indexOf("Check passed; commit abc1234.");
    expect(newer).toBeGreaterThan(-1);
    expect(older).toBeGreaterThan(newer);
  });

  it("a fix round's interim stops after a read hand-off don't wake; its own hand-off line does (RISA-2645)", async () => {
    const { main, stop, wait, shown, lineless } = fixture();
    stop(handbackTranscript());
    expect(await wait()).toEqual(HANDED);
    await shown();
    // Resumed for a fix: it works, and stops with nothing out and no hand-off line, which
    // an older release wrote final.
    const resumed = [
      handbackTranscript(),
      user("Fix request: the widget sorts names case-blind."),
      ...toolCall("f1", "Bash", { command: "git merge --no-ff prd/T" }, "Merge made."),
      assistant([{ type: "text", text: "Merged; now the fix." }]),
    ].join("\n");
    lineless("Merged; now the fix.");
    expect(readHandoff(main, "T", 2)).toMatchObject({ final: true, text: "Merged; now the fix." });
    expect(await wait(0.05)).toBeNull();
    // Its new hand-off line wakes the orchestrator.
    stop(resumed, "Hand-off: slice 2\n\nFixed: names sort case-blind.");
    expect(await wait()).toEqual(HANDED);
  });

  /** A plain-text stop: its hand-off line makes it final. */
  const plain = (/** @type {string} */ text) =>
    [user('You are the agent for slice 2 of the "T" PRD.'), assistant([{ type: "text", text }])].join("\n");

  it("a slice merged once and then given a fix commit is merged earlier; its new hand-off line wakes (RISA-2666)", async () => {
    const f = fixture(false, "remerged");
    f.lineless("Merged; now the fix.");
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: true });
    expect(await f.actions()).not.toContain("handoff");
    f.stop(plain("Hand-off: slice 2\n\nFixed: names sort case-blind."));
    expect(await f.actions()).toEqual(["handoff"]);
  });

  it("a slice cut from a merged slice's branch, never merged itself, reports its first plain hand-off (RISA-2666)", async () => {
    const f = fixture(false, "stacked");
    f.lineless("Done: the widget sorts by name.");
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: true });
    expect(await f.actions()).toEqual(["handoff"]);
  });

  it("a mark after a hand-off counts as acted on; one before it doesn't (RISA-2666)", async () => {
    const f = fixture();
    // Nudged while it worked: its first plain hand-off still reports.
    await f.mark("nudged");
    f.lineless("Done: the widget sorts by name.");
    expect(await f.actions()).toEqual(["handoff"]);
    // The orchestrator replies to it, and the agent works and stops again in plain text.
    await f.mark("replied");
    f.lineless("Looking at the reply.");
    expect(readHandoff(f.main, "T", 2)).toMatchObject({ final: true, text: "Looking at the reply." });
    expect(await f.actions()).not.toContain("handoff");
    // A fresh hand-off line reports as now.
    f.stop(plain("Hand-off: slice 2\n\nReplied: the widget sorts by name."));
    expect(await f.actions()).toEqual(["handoff"]);
  });

  it("a subagent that isn't a slice's agent, or another session's SubagentStop, writes nothing", () => {
    const root = realpathSync(testTempDir("watch-handback-"));
    const main = join(root, "main");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "prd-T.json"), JSON.stringify({ kind: "prd", topic: "T", pid: 4242 }));
    writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: 4243 }));
    const agentFile = join(root, "agent-c3.jsonl");
    const stop = (/** @type {string} */ name, /** @type {string} */ pid) =>
      runHook(
        JSON.stringify({
          hook_event_name: "SubagentStop",
          session_id: "orch",
          agent_transcript_path: agentFile,
          agent_id: "c3",
        }),
        { RISA_SESSION_NAME: name, RISA_SESSIONS_DIR: sessions, RISA_SESSION_PID: pid },
      );
    writeFileSync(agentFile, `${handbackTranscript("Find where the widget sorts in T.")}\n`);
    stop("prd-T", "4242");
    expect(readHandoff(main, "T", 2)).toBeNull();
    writeFileSync(agentFile, `${handbackTranscript()}\n`);
    stop("backlog", "4243");
    expect(readHandoff(main, "T", 2)).toBeNull();
  });
});
