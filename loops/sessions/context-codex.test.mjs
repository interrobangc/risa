// The live readings of a Codex session (offload-codex-app-server-1 slice 4): the companion of
// the driver, on the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH, stores app-server's token usage
// as the session's size, which the session's context hook sizes it by, and writes app-server's rate-limit
// snapshots as the session's usage reading under `codex:<home>`. Every session, home and figure is made up.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { adapterFor } from "../providers/door.ts";
import { readReadings, readUsage } from "../usage/door.ts";
import { codexSize, contextDirOf, sizeRecord } from "./context-size.ts";
import { NAME, THREAD, endSessions, startSession, wait } from "../test-support/codex-session-fixture.ts";
import { runSliceHook, sliceReminder } from "../build/slice-hook.ts";

// Unix seconds, as app-server sends resetsAt; years ahead, so the merge never drops them as past.
const FIVE_RESET = Date.parse("2036-12-01T14:00:00Z") / 1000;
const WEEK_RESET = Date.parse("2036-12-05T09:00:00Z") / 1000;
// Sized as codex-companion.test.mjs's: a driver's start takes seconds of a busy machine's time.
const CASE = { timeout: scaledWait(40_000) };

const usage = (input, cached) => ({
  method: "thread/tokenUsage/updated",
  params: {
    threadId: THREAD,
    turnId: "turn-1",
    tokenUsage: {
      total: { inputTokens: input * 3, cachedInputTokens: cached * 3, outputTokens: 30 },
      last: { inputTokens: input, cachedInputTokens: cached, outputTokens: 10 },
    },
  },
});
const limits = (snapshot) => ({ method: "account/rateLimits/updated", params: { rateLimits: snapshot } });
const win = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });

/** A session on the fake with CUES (the fake's script lines), its usage folder beside its sessions'. */
const start = (cues) => {
  const s = startSession({ cues });
  return { ...s, usageDir: join(s.sessions, "..", ".usage") };
};

afterEach(endSessions);

/** The Codex slice's hook output for one finished Bash call; Codex hands no Claude transcript. */
function hook(d, pid) {
  const record = {
    pid,
    kind: "slice",
    headless: true,
    cli: "codex",
    sessionId: THREAD,
    launchId: d.env.RISA_SESSION_ID,
  };
  writeFileSync(join(d.sessions, `${NAME}.json`), JSON.stringify(record));
  const input = {
    hook_event_name: "PostToolUse",
    session_id: THREAD,
    cwd: d.dir,
    tool_name: "Bash",
    tool_input: { command: "ls" },
    tool_response: "",
  };
  return runSliceHook(JSON.stringify(input), d.env);
}

describe("a Codex session's live size", CASE, () => {
  it("is app-server's last input or cached input, which the hook records and reminds on past soft", async () => {
    const d = start([{ on: "turn/start", send: [usage(180_000, 179_000)] }]);
    const { pid } = d;
    await wait(() => codexSize(d.sessions, NAME, pid) !== null);
    expect(codexSize(d.sessions, NAME, pid)).toBe(180_000);
    // Another pid's (a rotated session's) size isn't this one's.
    expect(codexSize(d.sessions, NAME, pid + 1)).toBeNull();
    expect(JSON.parse(hook(d, pid)).hookSpecificOutput).toEqual({
      hookEventName: "PostToolUse",
      additionalContext: sliceReminder(180_000),
    });
    expect(sizeRecord(contextDirOf(d.sessions), NAME, pid)).toMatchObject({ size: 180_000 });
  });

  it("is silent under soft, sizing by cached input when it is the larger", async () => {
    const d = start([{ on: "turn/start", send: [usage(100, 170_000)] }]);
    const { pid } = d;
    await wait(() => codexSize(d.sessions, NAME, pid) !== null);
    expect(hook(d, pid)).toBe("");
    expect(sizeRecord(contextDirOf(d.sessions), NAME, pid)).toMatchObject({ size: 170_000 });
  });
});

describe("a Codex session's usage reading", CASE, () => {
  // Notifications are handled in order: once the size pushed after them is stored, they are in.
  const after = (d, pid, size) => wait(() => codexSize(d.sessions, NAME, pid) === size);

  it("takes the read at start, then each pushed snapshot under codex:<home>, by window length and limit id", async () => {
    // The read's reply is the fake's own: limit id codex, 10% of the five-hour, 20% of the weekly.
    const d = start([
      {
        on: "turn/steer",
        send: [
          // A window of another length is skipped; the five-hour one is taken.
          limits({ limitId: null, primary: win(42, 300, FIVE_RESET), secondary: win(88, 60, WEEK_RESET) }),
          // Another meter: nothing of it lands under codex:<home>.
          limits({ limitId: "codex_other", primary: win(99, 300, FIVE_RESET) }),
          usage(5_000, 0),
        ],
      },
    ]);
    const { pid } = d;
    const env = { ...d.env, RISA_USAGE_DIR: d.usageDir };
    const account = adapterFor("codex").account.key(env);
    await wait(() => existsSync(d.usageDir) && readReadings(d.usageDir).length > 0);
    const [first] = readReadings(d.usageDir);
    expect(first).toMatchObject({ session: NAME, pid, account });
    expect(first.windows.fiveHour).toMatchObject({
      percent: 10,
      resetsAt: new Date(2_000_000_000_000).toISOString(),
    });
    expect(first.windows.sevenDay).toMatchObject({
      percent: 20,
      resetsAt: new Date(2_100_000_000_000).toISOString(),
    });

    d.send("mail is waiting");
    await after(d, pid, 5_000);
    const [r] = readReadings(d.usageDir);
    expect(r.windows.fiveHour).toMatchObject({ percent: 42, resetsAt: "2036-12-01T14:00:00.000Z" });
    expect(r.windows.sevenDay).toMatchObject({ percent: 20 });
    const now = Date.parse(r.windows.fiveHour.at);
    expect(readUsage(d.usageDir, { env, now, account })?.fiveHour).toMatchObject({
      percent: 42,
      resetsAt: FIVE_RESET * 1000,
    });
  });

  it("writes nothing for a snapshot of another limit id alone", async () => {
    const d = start([
      // No reply to the read: only the pushed snapshot could write.
      { on: "account/rateLimits/read", raw: [] },
      {
        on: "turn/start",
        send: [limits({ limitId: "codex_other", primary: win(99, 300, FIVE_RESET) }), usage(5_000, 0)],
      },
    ]);
    await after(d, d.pid, 5_000);
    expect(existsSync(d.usageDir)).toBe(false);
  });
});
