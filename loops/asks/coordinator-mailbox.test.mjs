// A live coordinator is the mailbox's one reader (agent-roles slice 7): the context hook
// (context.ts runHook's messages) and `messages --wait` (message.ts) leave a waiting
// message to the coordinator while its record is live, and take it as today when it is
// dead. Each run is a child (runGroup) on a temp main checkout, mailbox and sessions
// folder; the live coordinator is a sleeping child under a record that started with it.
// With a live tender too (agent-roles-tender), the coordinator's hook leaves a fresh report
// to it (messages.ts leftToTender): not printed, stamped delivered or counted as waiting.
// The backlog session's own folder and the senders it owns: coordinator-mailbox-backlog.test.mjs.
// The fixture: test-support/mailbox-fixture.ts.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backlogMailbox, listMessages } from "./messages.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import {
  CLI,
  PID,
  REPORT,
  from,
  hook,
  liveProcess,
  noteOf,
  setup,
  strayStores,
  wait,
} from "../test-support/mailbox-fixture.ts";

// No case clones into its home's default inbox store, the account's ~/.risa/inbox-store
// outside a test (RISA-3987).
afterEach(() => expect(strayStores()).toEqual([]));

const MESSAGES = new URL("./messages.ts", import.meta.url).href;
const STORE = new URL("../../backlog/inbox-store-write.ts", import.meta.url).href;

/** A mailbox of a fresh report and four plain messages: the hook takes three a call. */
const reportAndPlain = (s) => {
  s.send(REPORT);
  for (const text of ["one", "two", "three", "four"]) s.send(`plain ${text}`);
};

describe("the fixture's env", () => {
  it("keeps a child's inbox store inside the fixture's own root, never the account's (RISA-2184)", () => {
    const s = setup();
    const code = `import { storeRoot } from ${JSON.stringify(STORE)}; process.stdout.write(storeRoot());`;
    const r = runGroup("node", ["--input-type=module", "-e", code], {
      encoding: "utf8",
      limit: 30,
      env: s.env,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(join(s.root, "clones"));
  });
});

describe("with a live coordinator", () => {
  it("the hook run as the main backlog session delivers nothing; run as the coordinator it delivers", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send("the release tag moved to v2");
      const r = hook(s, "backlog", PID);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      expect(s.delivered()).toEqual([]);
      const c = hook(s, "coordinator", live.pid);
      expect(c.status).toBe(0);
      expect(noteOf(c)).toContain("m1 from harbor");
      expect(noteOf(c)).toContain("the release tag moved to v2");
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
    }
  });

  it("messages --wait as the main backlog session keeps waiting, taking nothing; as the coordinator it prints and delivers", () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("backlog", "backlog", backlog.pid);
      s.send("already here");
      const r = wait(s, "backlog", 2);
      expect(r.error?.code).toBe("ETIMEDOUT");
      expect(r.stdout).toBe("");
      expect(s.delivered()).toEqual([]);
      const c = wait(s, "coordinator");
      expect(c.status).toBe(0);
      expect(c.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}already here$/m);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });

  it("a backlog session's wait begun before the coordinator came up leaves the batch and takes mail to the backlog", () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("backlog", "backlog", backlog.pid);
      // The wait starts with no coordinator record; a second later the record, then a
      // project message, then one to the backlog's own folder, which ends the wait.
      const create = `import { createMessage } from ${JSON.stringify(MESSAGES)};
createMessage(process.env.WAIT_BOX, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "the tide is in" });
createMessage(process.env.WAIT_OWN, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "for the backlog" });`;
      const script = `node "$WAIT_CLI" messages --wait --main "$WAIT_MAIN" &
w=$!
sleep 1
printf '%s' "$WAIT_RECORD" > "$RISA_SESSIONS_DIR/coordinator.json"
node --input-type=module -e "$WAIT_CREATE"
wait $w
echo "exit $?"`;
      const r = runGroup("bash", ["-c", script], {
        encoding: "utf8",
        limit: 30,
        env: {
          ...s.env,
          RISA_SESSION_NAME: "backlog",
          WAIT_CLI: CLI,
          WAIT_MAIN: s.root,
          WAIT_BOX: s.box,
          WAIT_OWN: backlogMailbox(s.root),
          WAIT_RECORD: s.record("coordinator", "coordinator", live.pid),
          WAIT_CREATE: create,
        },
      });
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain("for the backlog");
      expect(r.stdout).not.toContain("the tide is in");
      expect(r.stdout).toMatch(/^exit 0$/m);
      expect(listMessages(s.box)).toHaveLength(1);
      expect(s.delivered()).toEqual([]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });

  it("with a live tender too, the coordinator's hook leaves the fresh report undelivered and uncounted", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("tender", "tender", live.pid);
      reportAndPlain(s);
      const c = hook(s, "coordinator", live.pid);
      expect(c.status).toBe(0);
      const note = noteOf(c);
      expect(note).not.toContain(REPORT);
      expect(note).toContain("m2 from harbor");
      expect(note).toContain("m4 from harbor");
      expect(note).toContain("1 more waiting");
      expect(s.delivered()).toEqual(["m2", "m3", "m4"]);
      const again = hook(s, "coordinator", live.pid);
      expect(noteOf(again)).toContain("plain four");
      expect(noteOf(again)).not.toContain(REPORT);
      expect(noteOf(again)).not.toContain("more waiting");
      expect(s.delivered()).toEqual(["m2", "m3", "m4", "m5"]);
    } finally {
      live.stop();
    }
  });

  it("with a live tender and RISA_REPORT_MIN=0, the coordinator's hook delivers the report too", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("tender", "tender", live.pid);
      reportAndPlain(s);
      const c = hook({ ...s, env: { ...s.env, RISA_REPORT_MIN: "0" } }, "coordinator", live.pid);
      expect(c.status).toBe(0);
      expect(noteOf(c)).toContain(REPORT);
      expect(noteOf(c)).toContain("2 more waiting");
      expect(s.delivered()).toEqual(["m1", "m2", "m3"]);
    } finally {
      live.stop();
    }
  });

  it("with no tender record, the coordinator's hook delivers the report as any message", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send(REPORT);
      s.send("plain one");
      const c = hook(s, "coordinator", live.pid);
      expect(c.status).toBe(0);
      expect(noteOf(c)).toContain(REPORT);
      expect(noteOf(c)).toContain("plain one");
      expect(s.delivered()).toEqual(["m1", "m2"]);
    } finally {
      live.stop();
    }
  });
});

describe("with the coordinator's record dead", () => {
  it("the hook delivers to the backlog session as today", () => {
    const s = setup();
    s.write("coordinator", "coordinator", PID);
    s.send("hello");
    const r = hook(s, "backlog", PID);
    expect(r.status).toBe(0);
    expect(noteOf(r)).toContain("m1 from harbor");
    expect(s.delivered()).toEqual(["m1"]);
  });

  it("a message the ended coordinator's hook was shown still reaches the backlog session's hook (RISA-1670)", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send("part 1");
      expect(noteOf(hook(s, "coordinator", live.pid))).toContain("part 1");
    } finally {
      live.stop();
    }
    s.write("coordinator", "coordinator", PID);
    s.send("part 2");
    const note = noteOf(hook(s, "backlog", PID));
    expect(note).toContain("part 1");
    expect(note).toContain("part 2");
    expect(noteOf(hook(s, "backlog", PID))).toBe("");
  });

  it("messages --wait as the backlog session prints and delivers as today", () => {
    const s = setup();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", PID);
      s.write("backlog", "backlog", backlog.pid);
      s.send("hello");
      const r = wait(s, "backlog");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}hello$/m);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      backlog.stop();
    }
  });

  it("with a live tender, the backlog session's hook delivers a fresh report as today", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", PID);
      s.write("tender", "tender", live.pid);
      s.send(REPORT);
      const r = hook(s, "backlog", PID);
      expect(r.status).toBe(0);
      expect(noteOf(r)).toContain(REPORT);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
    }
  });
});
