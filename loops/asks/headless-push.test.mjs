// A headless session's questions reach the phone (RISA-438): `ask` from a headless
// record's session files the question with push: "dispatcher" and prints the headless
// line; asks.ts toPush picks what to push; the dispatcher's tick (dispatch/dispatch-fixture.mjs's
// throwaway repo, its stub claude) starts one helper a tick and marks it pushed. Nothing
// real is started. All projects and machines are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createAsk } from "../attention/door.ts";
import { toPush } from "./asks.ts";
import { recordVerdict } from "./skeptics.ts";
import {
  T0,
  askFile,
  claudeCalls,
  asks,
  calls,
  env,
  loops,
  ok,
  helperStarts,
  root,
  scripts,
  sessions,
  stubBin,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";

const HEADLESS_LINE = "Headless session: the dispatcher pushes this question; nothing to send.";

useDispatchRepo();

/** A record for NAME: headless or a tab session's. */
const recordFor = (/** @type {string} */ name, headless = true) => {
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `${name}.json`),
    JSON.stringify({
      pid: 999_999,
      kind: "prd",
      topic: name.replace(/^prd-/, ""),
      ...(headless ? { headless: "true", sessionId: "s-1", bgId: "b1", configDir: "/c" } : {}),
    }),
  );
};

/** `ask` from session NAME (RISA_SESSION_NAME and --session), past a skeptic's ask verdict. */
const askFrom = (/** @type {string} */ name, /** @type {string[]} */ args) => {
  const skepticDir = mkdtempSync(join(root, "skeptic-"));
  const question = args[args.indexOf("--question") + 1];
  const extra = [];
  if (args.includes("--question")) {
    const id = recordVerdict(skepticDir, {
      kind: "ask",
      verdict: "ask",
      why: "the user's call",
      topic: "x",
      question,
      offers: [],
      askerClass: "waits",
    }).id;
    extra.push("--skeptic", id, "--waits");
  }
  return spawnSync(
    "node",
    [scripts("asks/ask.ts"), "ask", "--topic", "x", ...args, "--session", name, ...extra],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...env, RISA_ASKS_DIR: asks, RISA_SKEPTIC_DIR: skepticDir, RISA_SESSION_NAME: name },
    },
  );
};

describe("ask from a headless session", () => {
  it("files a question with push: dispatcher and prints the headless line, not the PushNotification one", () => {
    recordFor("prd-x");
    const r = askFrom("prd-x", ["--question", "Land wave 1 now?"]);
    expect(r.status).toBe(0);
    const lines = r.stdout.split("\n");
    expect(lines[0]).toBe("a1");
    expect(lines[1]).toBe(HEADLESS_LINE);
    expect(r.stdout).not.toContain("Now send a PushNotification");
    expect(askFile("a1").push).toBe("dispatcher");
    expect(askFile("a1")).not.toHaveProperty("pushedAt");
  });

  it("from a tab record, as before: no push field, the PushNotification line", () => {
    recordFor("prd-x", false);
    const r = askFrom("prd-x", ["--question", "Land wave 1 now?"]);
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[1]).toMatch(/^Now send a PushNotification: .*x: Land wave 1 now\?$/);
    expect(r.stdout).not.toContain(HEADLESS_LINE);
    expect(askFile("a1")).not.toHaveProperty("push");
  });

  it("a report from a headless one has no push", () => {
    recordFor("prd-x");
    const r = askFrom("prd-x", ["--report", "Wave 1 landed."]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain(HEADLESS_LINE);
    expect(askFile("a1")).not.toHaveProperty("push");
  });
});

describe("toPush", () => {
  it("the open unpushed ones, oldest first; answered, dismissed and pushed ones skipped", () => {
    const base = { kind: "question", session: "prd-x", topic: "x", options: [], recommended: null };
    const a = (/** @type {string} */ id, /** @type {number} */ min, extra = {}) => ({
      ...base,
      id,
      text: id,
      askedAt: new Date((T0 + min * 60) * 1000).toISOString(),
      answer: null,
      answeredAt: null,
      doneAt: null,
      push: "dispatcher",
      ...extra,
    });
    const list = [
      a("a1", 5),
      a("a2", 1),
      a("a3", 0, { answeredAt: "2027-01-01T00:00:00.000Z", answer: "yes" }),
      a("a4", 0, { doneAt: "2027-01-01T00:00:00.000Z" }),
      a("a5", 0, { pushedAt: "2027-01-01T00:00:00.000Z" }),
      a("a6", 0, { push: undefined }),
      { ...a("a7", 0), kind: "report" },
    ];
    expect(toPush(list).map((x) => x.id)).toEqual(["a2", "a1"]);
  });
});

describe("the tick pushes a headless session's question", () => {
  const usageDir = () => join(loops, ".usage");
  beforeEach(() => rmSync(usageDir(), { recursive: true, force: true }));

  /** File a question as `ask` does from prd-x (tab record, so its line is printed), then mark it headless. */
  const fileTwo = () => {
    recordFor("prd-x", false);
    const shown = askFrom("prd-x", ["--question", "Land wave 1 now?"]).stdout.split("\n")[1];
    const line = shown.slice("Now send a PushNotification: ".length);
    execFileSync("node", [scripts("asks/ask.ts"), "asks", "--done", "a1"], {
      env: { ...env, RISA_ASKS_DIR: asks },
    });
    recordFor("prd-x");
    expect(askFrom("prd-x", ["--question", "Land wave 1 now?"]).stdout).toContain(HEADLESS_LINE);
    askFrom("prd-x", ["--question", "Rotate now?"]);
    return line;
  };

  it("one helper a tick, oldest first, with the line ask would have printed; marked pushedAt", () => {
    const line = fileTwo();
    const out = ok(["--once"]);
    expect(out).toContain("push: pushed a2 (x) for prd-x");
    const opened = helperStarts();
    expect(opened).toHaveLength(1);
    // Its prompt, the start's last argument, carries the line.
    expect(opened[0].at(-1)).toContain(JSON.stringify(line).slice(1, -1));
    expect(askFile("a2").pushedAt).toBe(new Date(T0 * 1000).toISOString());
    expect(askFile("a3")).not.toHaveProperty("pushedAt");
    ok(["--once"]);
    expect(helperStarts()).toHaveLength(2);
    expect(askFile("a3").pushedAt).toBeTruthy();
    ok(["--once"]);
    expect(helperStarts()).toHaveLength(2);
  });

  it("sends none while limited", () => {
    fileTwo();
    mkdirSync(usageDir(), { recursive: true });
    writeFileSync(
      join(usageDir(), "reader.json"),
      JSON.stringify({
        session: "reader",
        windows: {
          fiveHour: {
            percent: 99.7,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
      }),
    );
    const out = ok(["--once"], { RISA_USAGE_WATCH: "" });
    expect(out).toContain("usage: now limited");
    expect(out).not.toContain("push:");
    expect(helperStarts()).toEqual([]);
    expect(askFile("a2")).not.toHaveProperty("pushedAt");
  });

  it("a helper that didn't start leaves it unpushed, and the next tick sends it", () => {
    fileTwo();
    const out = ok(["--once"], { STUB_BG_FAIL: "dispatch-push" });
    expect(out).toContain(
      "push: dispatch-push didn't start for a2 (tried again next tick): headless: dispatch-push didn't start headless: stub: --bg refused",
    );
    expect(helperStarts()).toHaveLength(1);
    expect(askFile("a2")).not.toHaveProperty("pushedAt");
    expect(ok(["--once"])).toContain("push: pushed a2 (x) for prd-x");
    expect(helperStarts()).toHaveLength(2);
    expect(askFile("a2").pushedAt).toBeTruthy();
  });

  /** The ids `claude rm` was called with, each call's whole arguments. */
  const removals = () =>
    claudeCalls()
      .filter((c) => c.args[0] === "rm")
      .map((c) => c.args.slice(1));
  const rowFile = () => join(stubBin, "claude-bg.row.json");
  /** One question pushed: its helper's job id, running (the stub's row) until `endHelper`. */
  const pushOne = () => {
    createAsk(asks, { kind: "question", topic: "x", text: "Go?", session: "prd-y", push: "dispatcher" });
    ok(["--once"]);
    return JSON.parse(readFileSync(rowFile(), "utf8")).id;
  };
  const endHelper = () => rmSync(rowFile());

  // Each tick is its own dispatcher process, so every one here is a restart too.
  it("an ended helper is removed once by a later tick; a running one is left", () => {
    const id = pushOne();
    ok(["--once"]);
    expect(removals()).toEqual([]);
    endHelper();
    ok(["--once"]);
    ok(["--once"]);
    expect(removals()).toEqual([[id]]);
  });

  it("a session of the helper's name that no launch recorded is never removed", () => {
    const id = pushOne();
    const row = JSON.parse(readFileSync(rowFile(), "utf8"));
    // The helper ended; another dispatch-push, opened by hand, is listed with no live process.
    const other = {
      ...row,
      id: "0ddba11e",
      sessionId: "0ddba11e-0000-4000-8000-000000000000",
      pid: undefined,
    };
    writeFileSync(rowFile(), JSON.stringify(other));
    ok(["--once"]);
    ok(["--once"]);
    expect(removals()).toEqual([[id]]);
  });

  it("a removal that fails is tried a bounded number of times and logged once", () => {
    const id = pushOne();
    endHelper();
    const logs = Array.from({ length: 5 }, () => ok(["--once"], { STUB_RM_FAIL: "1" }));
    expect(removals()).toEqual([[id], [id], [id]]);
    expect(logs.filter((l) => l.includes(id))).toHaveLength(1);
  });

  it("a dry run says what it would push and writes nothing", () => {
    createAsk(asks, {
      kind: "question",
      topic: "x",
      text: "Go?",
      session: "prd-y",
      push: "dispatcher",
      now: T0 * 1000,
    });
    const out = ok(["--once", "--dry-run"]);
    expect(out).toContain("push: would push a1 for prd-y: x: Go?");
    expect(helperStarts()).toEqual([]);
    expect(JSON.parse(readFileSync(join(asks, "a1.json"), "utf8"))).not.toHaveProperty("pushedAt");
    expect(calls("open")).toEqual([]);
  });
});
