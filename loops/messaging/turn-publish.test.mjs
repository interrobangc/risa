// The turn publisher (loops/messaging/turn-publish.ts) on one freshHub for the file, its sources temp
// files. Each test has a project of its own; projects, machines, sessions and runs are fictional.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { publishTurns } from "./turn-publish.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const MACHINE = "galley";
const T0 = Date.parse("2026-11-30T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T0 + s * 1000).toISOString();

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("turn-publish");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);

/** Transcript lines, as Claude writes them. */
const claude = {
  prompt: (/** @type {string} */ run, /** @type {string} */ text, s = 0) =>
    JSON.stringify({
      type: "user",
      sessionId: run,
      promptSource: "typed",
      timestamp: at(s),
      message: { role: "user", content: text },
    }) + "\n",
  text: (/** @type {string} */ run, /** @type {string} */ id, /** @type {string} */ text, s = 0) =>
    JSON.stringify({
      type: "assistant",
      sessionId: run,
      timestamp: at(s),
      message: { id, role: "assistant", content: [{ type: "text", text }] },
    }) + "\n",
  tool: (/** @type {string} */ run, s = 0) =>
    JSON.stringify({
      type: "assistant",
      sessionId: run,
      timestamp: at(s),
      message: { id: "m-tool", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
    }) +
    "\n" +
    JSON.stringify({
      type: "user",
      sessionId: run,
      timestamp: at(s),
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    }) +
    "\n" +
    JSON.stringify({
      type: "user",
      sessionId: run,
      isMeta: true,
      timestamp: at(s),
      message: { content: "<command-name>/x</command-name>" },
    }) +
    "\n",
};

let p = 0;
/** A project no other test uses: its folder, sessions folder, a scan and its stored turns. */
function project() {
  const name = `orchard-${p++}`;
  const root = join(dir, name);
  const sessions = join(root, ".sessions");
  mkdirSync(join(sessions, ".headless"), { recursive: true });
  /** @type {Map<string, any>} */
  const cursors = new Map();
  return {
    name,
    root,
    sessions,
    cursors,
    scan: (/** @type {any[]} */ rows, /** @type {any} */ opts = {}) =>
      publishTurns({
        scanned: [[name, rows]],
        dirs: new Map([[name, sessions]]),
        machine: MACHINE,
        cursors,
        call,
        log: () => {},
        ...opts,
      }),
    stored: async () =>
      (
        await db.query(
          "select session, run, n, role, text from session_turns where project = $1 order by run, n",
          [name],
        )
      ).map((/** @type {any} */ r) => `${r.session} ${r.run} ${r.n} ${r.role} ${r.text}`),
  };
}

describe("publishTurns", () => {
  it("sends a Claude transcript's turns once each, numbered per run, whole lines only, resuming after a restart", async () => {
    const pr = project();
    const file = join(pr.root, "run-a.jsonl");
    writeFileSync(
      file,
      claude.prompt("run-a", "plant the rows") +
        claude.text("run-a", "m1", "Planting.", 1) +
        claude.tool("run-a", 2) +
        claude.text("run-a", "m1", "Rows planted.", 3) +
        claude.prompt("run-a", "water them", 4) +
        claude.text("run-a", "m2", "Watered.", 5),
    );
    const rows = [{ name: "orchard-backlog", transcript: file, cli: null }];
    expect(await pr.scan(rows)).toEqual({ sent: 5, failed: 0 });
    expect(await pr.stored()).toEqual([
      "orchard-backlog run-a 0 user plant the rows",
      "orchard-backlog run-a 1 assistant Planting.",
      "orchard-backlog run-a 2 assistant Rows planted.",
      "orchard-backlog run-a 3 user water them",
      "orchard-backlog run-a 4 assistant Watered.",
    ]);

    appendFileSync(file, claude.text("run-a", "m2", "Then pruned.", 6));
    expect(await pr.scan(rows)).toEqual({ sent: 1, failed: 0 });

    // A half-written last line waits until it is whole.
    const line = claude.text("run-a", "m3", "Harvest due.", 7);
    appendFileSync(file, line.slice(0, 20));
    expect(await pr.scan(rows)).toEqual({ sent: 0, failed: 0 });
    appendFileSync(file, line.slice(20));
    expect(await pr.scan(rows)).toEqual({ sent: 1, failed: 0 });

    // A restarted tender (fresh cursors) sends nothing again.
    expect(
      await publishTurns({
        scanned: [[pr.name, rows]],
        dirs: new Map(),
        machine: MACHINE,
        cursors: new Map(),
        call,
        log: () => {},
      }),
    ).toEqual({ sent: 0, failed: 0 });
    expect((await pr.stored()).slice(4)).toEqual([
      "orchard-backlog run-a 4 assistant Watered.",
      "orchard-backlog run-a 5 assistant Then pruned.",
      "orchard-backlog run-a 6 assistant Harvest due.",
    ]);
  });

  it("leaves the cursor on a failed append, and sends the turns at the next scan", async () => {
    const pr = project();
    const file = join(pr.root, "run-b.jsonl");
    writeFileSync(file, claude.prompt("run-b", "graft the pear"));
    const rows = [{ name: "orchard-graft", transcript: file }];
    expect(await pr.scan(rows)).toEqual({ sent: 1, failed: 0 });
    appendFileSync(file, claude.text("run-b", "m1", "Grafted.", 1));
    const failing = async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.append") throw new Error("hub down");
      return call(op, args);
    };
    expect(await pr.scan(rows, { call: failing })).toEqual({ sent: 0, failed: 1 });
    expect(await pr.scan(rows)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual([
      "orchard-graft run-b 0 user graft the pear",
      "orchard-graft run-b 1 assistant Grafted.",
    ]);
  });

  it("reads a Codex session only from its turns file, numbering each run from 0", async () => {
    const pr = project();
    const rollout = join(pr.root, "rollout.jsonl");
    writeFileSync(rollout, claude.prompt("rollout-run", "never sent"));
    const turns = join(pr.sessions, ".headless", "orchard-codex.codex.turns.jsonl");
    const t = (/** @type {string} */ run, /** @type {string} */ role, /** @type {string} */ text) =>
      JSON.stringify({ run, role, text, at: at(0) }) + "\n";
    writeFileSync(
      turns,
      t("", "user", "before a thread") +
        t("thr-1", "user", "prune the hedge") +
        t("thr-1", "assistant", "Pruned.") +
        t("thr-2", "user", "and the roses") +
        t("thr-2", "assistant", "Done."),
    );
    const rows = [{ name: "orchard-codex", cli: "codex", transcript: rollout }];
    expect(await pr.scan(rows)).toEqual({ sent: 4, failed: 0 });
    expect(await pr.stored()).toEqual([
      "orchard-codex thr-1 0 user prune the hedge",
      "orchard-codex thr-1 1 assistant Pruned.",
      "orchard-codex thr-2 0 user and the roses",
      "orchard-codex thr-2 1 assistant Done.",
    ]);
  });

  it("starts a new run at 0 when /clear starts a new transcript, dropping the old file's cursor", async () => {
    const pr = project();
    const first = join(pr.root, "run-c.jsonl");
    writeFileSync(
      first,
      claude.prompt("run-c", "count the apples") + claude.text("run-c", "m1", "Forty.", 1),
    );
    expect(await pr.scan([{ name: "orchard-count", transcript: first }])).toEqual({ sent: 2, failed: 0 });
    const second = join(pr.root, "run-d.jsonl");
    writeFileSync(second, claude.prompt("run-d", "now the pears"));
    expect(await pr.scan([{ name: "orchard-count", transcript: second }])).toEqual({ sent: 1, failed: 0 });
    expect([...pr.cursors.keys()].map((k) => k.split("\u0000")[2])).toEqual([second]);
    expect(await pr.stored()).toEqual([
      "orchard-count run-c 0 user count the apples",
      "orchard-count run-c 1 assistant Forty.",
      "orchard-count run-d 0 user now the pears",
    ]);
  });

  it("reads a gone session's transcript once more, sending its last block, and keeps the file", async () => {
    const pr = project();
    const file = join(pr.root, "run-e.jsonl");
    writeFileSync(file, claude.prompt("run-e", "stack the crates"));
    expect(await pr.scan([{ name: "orchard-stack", transcript: file }])).toEqual({ sent: 1, failed: 0 });
    // The block lands in the scan gap in which the session's pid dies.
    appendFileSync(file, claude.text("run-e", "m1", "Stacked.", 1));
    expect(await pr.scan([])).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual([
      "orchard-stack run-e 0 user stack the crates",
      "orchard-stack run-e 1 assistant Stacked.",
    ]);
    expect(existsSync(file)).toBe(true);
    expect(pr.cursors.size).toBe(0);
  });

  it("sets a gone Codex session's turns file aside, sends it, removes it, and numbers turns by their line's n", async () => {
    const pr = project();
    const headless = join(pr.sessions, ".headless");
    const turns = join(headless, "orchard-press.codex.turns.jsonl");
    const draft = join(headless, "orchard-press.codex.draft.json");
    const t = (/** @type {number} */ n, /** @type {string} */ role, /** @type {string} */ text) =>
      JSON.stringify({ run: "thr-9", n, role, text, at: at(n) }) + "\n";
    writeFileSync(turns, t(0, "user", "press the cider") + t(1, "assistant", "Pressing."));
    const rows = [{ name: "orchard-press", cli: "codex" }];
    expect(await pr.scan(rows)).toEqual({ sent: 2, failed: 0 });

    // The session goes with a turn unsent and a draft left; the hub is down.
    appendFileSync(turns, t(2, "assistant", "Pressed."));
    writeFileSync(draft, JSON.stringify({ run: "thr-9", n: 3, text: "Bott", at: at(3) }));
    const failing = async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.append") throw new Error("hub down");
      return call(op, args);
    };
    expect(await pr.scan([], { call: failing })).toEqual({ sent: 0, failed: 1 });
    const aside = readdirSync(headless).filter((f) => f.includes(".aside-"));
    expect(aside).toHaveLength(1);
    expect(existsSync(turns)).toBe(false);
    expect(existsSync(draft)).toBe(false);

    // The driver appends after the rename: a fresh turns file with no live row and no cursor is
    // set aside as unseen and sent the same round as the older aside (RISA-4303).
    appendFileSync(turns, t(3, "assistant", "Bottled."));
    const old = new Date(Date.now() - 5000); // a whole-second file system: not the scan's second
    utimesSync(turns, old, old);
    expect(await pr.scan([])).toEqual({ sent: 2, failed: 0 });
    expect(readdirSync(headless)).toEqual([]);
    expect(await pr.stored()).toEqual([
      "orchard-press thr-9 0 user press the cider",
      "orchard-press thr-9 1 assistant Pressing.",
      "orchard-press thr-9 2 assistant Pressed.",
      "orchard-press thr-9 3 assistant Bottled.",
    ]);

    expect(await pr.scan([])).toEqual({ sent: 0, failed: 0 });
    expect(readdirSync(headless)).toEqual([]);
    expect(pr.cursors.size).toBe(0);
  });

  describe("drafts", () => {
    const draftOf = async (/** @type {string} */ name) =>
      (await db.query("select run, n, text from session_drafts where project = $1", [name])).map(
        (/** @type {any} */ r) => `${r.run} ${r.n} ${r.text}`,
      );
    /** A call that counts its turns.draft calls. */
    const counting = () => {
      const calls = { n: 0 };
      return {
        calls,
        call: async (/** @type {string} */ op, /** @type {any} */ args) => {
          if (op === "turns.draft") calls.n++;
          return call(op, args);
        },
      };
    };
    const setup = () => {
      const pr = project();
      const headless = join(pr.sessions, ".headless");
      return {
        pr,
        headless,
        turns: join(headless, "orchard-vine.codex.turns.jsonl"),
        draft: join(headless, "orchard-vine.codex.draft.json"),
        rows: [{ name: "orchard-vine", cli: "codex" }],
        write: (/** @type {string} */ file, /** @type {number} */ n, /** @type {string} */ text) =>
          writeFileSync(file, JSON.stringify({ run: "thr-1", n, text, at: at(n) }) + "\n"),
      };
    };

    it("sends a changed draft once, replaces it when it grows, and clears it when its turn lands", async () => {
      const { pr, turns, draft, rows, write } = setup();
      const c = counting();
      write(draft, 0, "Pru");
      await pr.scan(rows, { call: c.call });
      expect(await draftOf(pr.name)).toEqual(["thr-1 0 Pru"]);
      await pr.scan(rows, { call: c.call });
      expect(c.calls.n).toBe(1);
      write(draft, 0, "Pruning the");
      await pr.scan(rows, { call: c.call });
      expect(await draftOf(pr.name)).toEqual(["thr-1 0 Pruning the"]);
      // The turn lands and the driver removes the draft file.
      writeFileSync(
        turns,
        JSON.stringify({ run: "thr-1", n: 0, role: "assistant", text: "Pruned.", at: at(1) }) + "\n",
      );
      rmSync(draft);
      await pr.scan(rows, { call: c.call });
      expect(await draftOf(pr.name)).toEqual([]);
    });

    it("clears the draft of a session that goes mid-draft", async () => {
      const { pr, draft, rows, write } = setup();
      write(draft, 0, "Half");
      await pr.scan(rows);
      expect(await draftOf(pr.name)).toEqual(["thr-1 0 Half"]);
      await pr.scan([]);
      expect(await draftOf(pr.name)).toEqual([]);
    });

    it("tries a failed draft send again at the next scan", async () => {
      const { pr, draft, rows, write } = setup();
      write(draft, 0, "Sap");
      const failing = async (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "turns.draft") throw new Error("hub down");
        return call(op, args);
      };
      expect(await pr.scan(rows, { call: failing })).toEqual({ sent: 0, failed: 1 });
      expect(await pr.scan(rows)).toEqual({ sent: 0, failed: 0 });
      expect(await draftOf(pr.name)).toEqual(["thr-1 0 Sap"]);
    });

    it("sends no draft for a Claude source", async () => {
      const pr = project();
      const file = join(pr.root, "run-f.jsonl");
      writeFileSync(file, claude.prompt("run-f", "hello"));
      writeFileSync(join(pr.sessions, ".headless", "orchard-claude.codex.draft.json"), "{}");
      const c = counting();
      await pr.scan([{ name: "orchard-claude", transcript: file }], { call: c.call });
      expect(c.calls.n).toBe(0);
    });
  });
});
