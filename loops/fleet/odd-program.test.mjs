// A record naming a program this release has no adapter for (a newer release's, a hand-edited one), beside a
// good one: each reader of many records says so of the odd one and still reads the other. All fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sessionSize } from "../sessions/context-size.ts";
import { isHosted, liveState } from "../sessions/liveness.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { presenceFacts } from "../sessions/presence-facts.ts";
import { tailFacts } from "./tender-tails.ts";
import { publishTurns } from "../messaging/door.ts";

const CAUSE = /no agent program "quill"/;
const AT = "2026-12-01T09:00:00.000Z";

/** Two rows with a transcript each: `odd`, of the program `quill`, then `good`. */
function rows() {
  const dir = testTempDir("odd-program-");
  return ["odd", "good"].map((name) => {
    const transcript = join(dir, `${name}.jsonl`);
    const said = { type: "user", sessionId: "r1", promptSource: "typed", timestamp: AT };
    writeFileSync(
      transcript,
      `${JSON.stringify({ ...said, message: { role: "user", content: "plot a course" } })}\n`,
    );
    return { name, transcript, pid: 7, ...(name === "odd" ? { cli: "quill" } : {}) };
  });
}

it("liveState is unknown with the cause, never dead, and the good record is judged as ever", () => {
  const started = Date.parse(AT);
  const probe = () => ({ state: "running", proc: { startedMs: started } });
  const states = [{ cli: "quill" }, {}].map((r) =>
    liveState({ pid: 7, started: AT, headless: r.cli ? "true" : undefined, ...r }, { now: started, probe }),
  );
  expect(states[0]).toEqual({ state: "unknown", cause: expect.stringMatching(CAUSE) });
  expect(states[1]).toEqual({ state: "live", pid: 7, startedMs: started });
  expect(isHosted({ headless: "true", cli: "quill" })).toBe(false);
});

it("tailFacts gives the odd row no turns, says why once a file, and reads the good one", () => {
  const said = [];
  const cache = new Map();
  const tails = () =>
    tailFacts(rowsHere, "orchard", cache, (l) => said.push(l)).map((f) => f.fact.turns.length);
  const rowsHere = rows();
  expect(tails()).toEqual([0, 1]);
  expect(tails()).toEqual([0, 1]);
  expect(said).toEqual([expect.stringMatching(CAUSE)]);
  // Its record put right, the same file is read.
  delete rowsHere[0].cli;
  expect(tails()).toEqual([1, 1]);
});

it("presenceFacts lists both, the odd one with its program and no run", () => {
  const facts = presenceFacts(rows(), "orchard", { machine: "galley", store: "orchard", sessions: [] });
  expect(facts.map((f) => [f.fact.tool, f.fact.run])).toEqual([
    ["quill", null],
    ["claude", "good"],
  ]);
});

it("publishTurns sends the good row's turns, and says once why the odd one's aren't", async () => {
  const sent = [];
  const said = [];
  const sessions = join(testTempDir("odd-program-"), ".sessions");
  mkdirSync(join(sessions, ".headless"), { recursive: true });
  const refused = new Set();
  const both = rows();
  for (let i = 0; i < 2; i++)
    await publishTurns({
      scanned: [["orchard", both]],
      dirs: new Map([["orchard", sessions]]),
      machine: "galley",
      cursors: new Map(),
      refused,
      call: async (op, args) => {
        if (op === "turns.append") sent.push(...args.turns.map((t) => t.session));
        return op === "turns.stored" ? [] : 1;
      },
      log: (l) => said.push(l),
    });
  expect(new Set(sent)).toEqual(new Set(["good"]));
  expect(said).toEqual([expect.stringMatching(CAUSE)]);
});

it("sessionSize is null for the odd session, its cause on stderr", () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const at = { sessions: "/none", name: "odd", pid: 7, transcript: rows()[0].transcript };
  expect(sessionSize({ cli: "quill" }, at)).toBeNull();
  expect(said.mock.calls.map((c) => c[0])).toEqual([expect.stringMatching(CAUSE)]);
});
