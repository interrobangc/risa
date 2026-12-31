// `risa ping` and `risa alarm` (phone.ts) in this process, on a test hub and with it down, the sender and the
// coordinator's mail stood in for. The project, its sessions and what breaks are fictional.
// Tests ./phone.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { HubDown, connect } from "../store/hub-db.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { phoneCommand } from "./phone.ts";

/** @type {string} */ let root;
/** @type {string} */ let url;
/** @type {any} */ let db;
/** @type {() => Promise<void>} */ let drop;
beforeAll(async () => {
  root = tempDir("phone-command-");
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
});
afterAll(async () => {
  await db?.end();
  await drop?.();
  removeTemp(root);
});
beforeEach(() => db.exec("delete from phone_notices"));

let nth = 0;
/** Bakery's checkout on a machine of its own. DOWN: its hub can't be reached. TAKES: a phone takes what its sender sends; null: it has no sender. */
function bakery({ down = false, takes = /** @type {boolean | null} */ (null) } = {}) {
  const home = join(root, `machine-${++nth}`);
  const main = join(home, "bakery");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const config = join(main, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), name: "bakery" }),
  );
  const machine = join(home, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({ repos: [], flavor: "none", ...(takes === null ? {} : { phone: { sender: ["ring"] } }) }),
  );
  for (const [name, kind] of [
    ["prd-tarts", "prd"],
    ["backlog", "backlog"],
    ["coordinator", "coordinator"],
  ])
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind, pid: 1, started: "2026-12-29" }));
  const w = { down, sent: /** @type {any[]} */ ([]), mail: /** @type {string[]} */ ([]) };
  const run = (/** @type {string[]} */ args, session = "prd-tarts") => {
    /** @type {string[]} */ const said = [];
    const given = {
      ...(w.down
        ? {
            hub: () => {
              throw new HubDown("no answer");
            },
          }
        : {}),
      ...(takes === null
        ? {}
        : {
            send: (/** @type {any} */ n) => {
              w.sent.push(n);
              return takes ? { taken: true } : { taken: false, why: "no device" };
            },
          }),
      mail: (/** @type {any} */ _to, /** @type {string} */ text) => void w.mail.push(text),
    };
    const say = (/** @type {string} */ line) => void said.push(line);
    const env = childEnv({
      HOME: home,
      RISA_CONFIG: config,
      RISA_MACHINE_CONFIG: machine,
      RISA_HUB_URL: url,
      RISA_MACHINE_NAME: "galley",
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: session,
    });
    // One sender in the machine config is a stand-in: nothing here may start it.
    const code = phoneCommand(args, { main, env, out: say, err: say, given: /** @type {any} */ (given) });
    return { code, said: said.join("\n") };
  };
  return { w, run };
}
const rows = () => db.query("select * from phone_notices order by created_at, id");

it("refuses a ping without the user's words, or longer than a phone shows", async () => {
  const { run } = bakery();
  expect(run(["ping", "the tarts are done"])).toMatchObject({
    code: 2,
    said: expect.stringContaining("--said"),
  });
  expect(run(["ping", "x".repeat(201), "--said", "ping me"]).code).toBe(2);
  expect(await rows()).toEqual([]);
});

it("files a ping with the words and the session whose chat a tap opens", async () => {
  const { run, w } = bakery();
  expect(run(["ping", "the tarts are done", "--said", "ping me when you're done"]).code).toBe(0);
  expect(await rows()).toMatchObject([
    {
      kind: "ping",
      project: "bakery",
      session: "prd-tarts",
      text: "the tarts are done",
      said: "ping me when you're done",
      machine: "galley",
      sent_at: null,
    },
  ]);
  expect(w.mail).toEqual([]);
});

it("rings one agent's alarm for the whole fleet, another only when asked, and ends the caller's own", async () => {
  const { run, w } = bakery();
  expect(run(["alarm", "every oven is cold"]).code).toBe(0);
  expect(w.mail).toEqual([expect.stringContaining("every oven is cold")]);
  const second = bakery();
  const refused = second.run(["alarm", "the flour is gone"], "backlog");
  expect(refused.code).toBe(0);
  expect(refused.said).toContain("bakery/prd-tarts");
  expect(refused.said).toContain("every oven is cold");
  expect(second.w.mail).toEqual([]);
  expect(await rows()).toHaveLength(1);
  // Not the caller's, and no alarm of a session at all.
  expect(second.run(["alarm", "--over"], "backlog").code).toBe(1);
  expect(second.run(["alarm", "the flour is gone", "--another"], "backlog").code).toBe(0);
  const open = await rows();
  expect(open).toHaveLength(2);
  expect(run(["alarm", "--over", "the ovens are on"]).code).toBe(0);
  const [theirs] = open.filter((/** @type {any} */ r) => r.session === "backlog");
  expect(run(["alarm", "--over", "--id", theirs.id]).code).toBe(0);
  expect((await rows()).every((/** @type {any} */ r) => r.over_at)).toBe(true);
});

it("ends no alarm of the watchdog's", async () => {
  await db.query(
    `insert into phone_notices (id, kind, project, title, text, tag, machine, expires_at)
       values ('w1', 'alarm', 'bakery', 'The hub', 'down', 'hub', 'galley', now() + interval '1 day')`,
  );
  const { run } = bakery();
  expect(run(["alarm", "--over", "--id", "w1"]).code).toBe(1);
  expect((await rows())[0].over_at).toBeNull();
});

it("sends by itself with the hub down, one alarm, and files it as sent once the hub is back", async () => {
  const { run, w } = bakery({ down: true, takes: true });
  expect(run(["ping", "the tarts are done", "--said", "ping me"]).code).toBe(0);
  expect(run(["alarm", "every oven is cold"]).code).toBe(0);
  expect(run(["alarm", "the flour is gone"]).said).toContain("every oven is cold");
  expect(w.sent.map((n) => [n.kind, n.session])).toEqual([
    ["ping", "prd-tarts"],
    ["alarm", "prd-tarts"],
  ]);
  w.down = false;
  expect(run(["alarm", "--over", "the ovens are on"]).code).toBe(0);
  expect(await rows()).toMatchObject([
    { id: w.sent[1].id, kind: "alarm", sent_at: expect.anything(), over_at: expect.anything() },
    { kind: "over", text: "the ovens are on", sent_at: null },
  ]);
  expect(w.sent).toHaveLength(2);
});

it("says an alarm is over by itself while the hub is still down", () => {
  const { run, w } = bakery({ down: true, takes: true });
  run(["alarm", "every oven is cold"]);
  expect(run(["alarm", "--over"]).code).toBe(0);
  expect(w.sent.map((n) => n.kind)).toEqual(["alarm", "over"]);
  expect(w.sent[1].tag).toBe(w.sent[0].tag);
  expect(run(["alarm", "--over"]).code).toBe(1);
});

it("exits 1 when nothing rang: no sender, or no phone that took it; the coordinator still hears of an alarm", () => {
  for (const takes of [null, false]) {
    const { run, w } = bakery({ down: true, takes });
    expect(run(["ping", "the tarts are done", "--said", "ping me"])).toMatchObject({
      code: 1,
      said: expect.stringContaining("nothing rang"),
    });
    expect(run(["alarm", "every oven is cold"]).code).toBe(1);
    expect(w.mail).toHaveLength(1);
    // Not counted as open: the next try rings.
    expect(run(["alarm", "every oven is cold"]).said).toContain("nothing rang");
  }
});
