// A live coordinator is the mailbox's one reader (agent-roles slice 7): `messages --wait`
// (message.ts) leaves a waiting message to the coordinator while its record is live, and
// takes it as today when it is dead. Each run is a child (runGroup) on a temp main checkout,
// mailbox (on the file's one hub: hub-mailbox-fixture.ts) and sessions folder; the live
// coordinator is a sleeping child under a record that started with it. The posted mail's
// readers, the tender's held reports among them: inbox-sweep.test.mjs.
// The backlog session's own folder and the senders it owns: coordinator-mailbox-backlog.test.mjs.
// The fixture: test-support/mailbox-fixture.ts.
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { backlogMailbox } from "./messages.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { fileHere, listHere, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import {
  CLI,
  PID,
  from,
  liveProcess,
  setup as setupOn,
  strayStores,
  wait,
} from "../test-support/mailbox-fixture.ts";

/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
beforeAll(async () => {
  hub = await mailboxHub("coordinator-mailbox-hub-");
});
afterAll(async () => {
  await hub?.drop();
});
// The CLI's node starts, and the hub children they run, share one compile cache (RISA-4495).
const compileCache = useCompileCache();
const setup = () => {
  const s = setupOn(hub);
  Object.assign(s.env, compileCache(s.root));
  return s;
};

// The case's own seeds and reads reach the hub in this process (RISA-4495): the waits it runs
// are the children under test.
/** TEXT filed in S's project mailbox, as a pickup leaves it. */
const send = (s, text) =>
  fileHere(s.root, [{ dir: s.box, message: { from, to: "lighthouse", text } }], s.env);
/** The ids of S's project mailbox's messages delivered. */
const delivered = async (s) => (await listHere(s.box)).filter((m) => m.deliveredAt).map((m) => m.id);

// No case clones into its home's default inbox store, the account's ~/.risa/inbox-store
// outside a test (RISA-3987).
afterEach(() => expect(strayStores()).toEqual([]));

const HUB_MAILBOX = new URL("../test-support/hub-mailbox-fixture.ts", import.meta.url).href;
const STORE = new URL("../../backlog/inbox-store-write.ts", import.meta.url).href;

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
  it("messages --wait as the main backlog session keeps waiting, taking nothing; as the coordinator it prints and delivers", async () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("backlog", "backlog", backlog.pid);
      await send(s, "already here");
      const r = wait(s, "backlog", 2);
      expect(r.error?.code).toBe("ETIMEDOUT");
      expect(r.stdout).toBe("");
      expect(await delivered(s)).toEqual([]);
      const c = wait(s, "coordinator");
      expect(c.status).toBe(0);
      expect(c.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}already here$/m);
      expect(await delivered(s)).toEqual(["m1"]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });

  it("a backlog session's wait begun before the coordinator came up leaves the batch and takes mail to the backlog", async () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("backlog", "backlog", backlog.pid);
      // The wait starts with no coordinator record; a second later the record, then a
      // project message, then one to the backlog's own folder, which ends the wait.
      // Both sent, then filed by one pickup, as this machine's would.
      const create = `import { hubPickup, hubSend } from ${JSON.stringify(HUB_MAILBOX)};
hubSend(process.env.WAIT_BOX, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "the tide is in" }, process.env);
hubSend(process.env.WAIT_OWN, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "for the backlog" }, process.env);
hubPickup(process.env.WAIT_MAIN, process.env);`;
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
      expect(await listHere(s.box)).toHaveLength(1);
      expect(await delivered(s)).toEqual([]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });
});

describe("with the coordinator's record dead", () => {
  it("messages --wait as the backlog session prints and delivers as today", async () => {
    const s = setup();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", PID);
      s.write("backlog", "backlog", backlog.pid);
      await send(s, "hello");
      const r = wait(s, "backlog");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}hello$/m);
      expect(await delivered(s)).toEqual(["m1"]);
    } finally {
      backlog.stop();
    }
  });
});
