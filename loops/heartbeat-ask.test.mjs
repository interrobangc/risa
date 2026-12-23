// A session's own AskUserQuestion is a question, not a stuck permission prompt (RISA-2621):
// the heartbeat's record update (applyHeartbeat) from fixture hook input, read back by
// the tender's waitingSessions from a temp heartbeat folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyHeartbeat, heartbeatEvent } from "./sessions/heartbeat-event.ts";
import { waitingSessions } from "./sessions/tend-waiting.ts";
import { testTempDir } from "./test-support/test-temp.mjs";

const LOOPS = "/fixture/main/.loops";
const NOW = Date.parse("2026-12-07T08:00:00Z");
const PID = 4242;
const facts = (/** @type {number} */ min) => ({ session: "backlog", pid: PID, now: NOW + min * 60_000 });
const start = (/** @type {string} */ tool, /** @type {string} */ id) =>
  heartbeatEvent({ hook_event_name: "PreToolUse", tool_name: tool, tool_use_id: id }, LOOPS);
const prompt = heartbeatEvent(
  {
    hook_event_name: "Notification",
    notification_type: "permission_prompt",
    message: "Claude needs your permission",
  },
  LOOPS,
);

/** The sessions the tender finds waiting, given RECORD as the live backlog session's heartbeat. */
function waiting(/** @type {any} */ record) {
  const loops = testTempDir("heartbeat-ask-");
  mkdirSync(join(loops, ".heartbeat", "backlog"), { recursive: true });
  writeFileSync(join(loops, ".heartbeat", "backlog", "session.json"), JSON.stringify(record));
  const live = [{ name: "backlog", record: { pid: PID } }];
  return waitingSessions(join(loops, ".sessions"), { now: NOW, live });
}

describe("a Notification while the session asks", () => {
  it("an open AskUserQuestion leaves waitingAt unset; a Bash call alone still sets it", () => {
    let r = applyHeartbeat(null, start("AskUserQuestion", "toolu_ask"), facts(0));
    r = applyHeartbeat(r, prompt, facts(1));
    expect(r.waitingAt).toBeNull();
    expect(waiting(r)).toEqual([]);

    let b = applyHeartbeat(null, start("Bash", "toolu_bash"), facts(0));
    b = applyHeartbeat(b, prompt, facts(1));
    expect(b.waitingAt).toBe(new Date(NOW + 60_000).toISOString());
    expect(waiting(b)).toEqual([{ session: "backlog", since: b.waitingAt }]);
  });
});
