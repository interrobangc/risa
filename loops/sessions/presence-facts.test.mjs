// The session list's facts (loops/sessions/presence-facts.ts) and fleet_read.session_list on one
// freshHub. Machines, projects, sessions and accounts are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { presenceFacts } from "./presence-facts.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const CONTEXT = { size: 1200, limit: 9000, hard: 12000, over: false, note: null };
const ROWS = [
  {
    name: "ovens",
    pid: 4207,
    state: "working",
    since: "2026-12-01T09:00:00.000Z",
    userAt: "2026-12-01T08:59:00.000Z",
    transcript: "/home/baker/.claude/projects/bakery/run-aa11.jsonl",
    cli: null,
    sessionId: null,
    model: "opus",
    liveModel: "claude-opus-5-6",
    configDir: null,
    context: CONTEXT,
  },
  {
    name: "proofing",
    pid: 4300,
    state: "idle",
    since: "2026-12-01T09:05:00.000Z",
    transcript: null,
    cli: "codex",
    sessionId: "thread-77",
    model: "gpt-5",
    configDir: "/srv/codex-pastry",
    context: CONTEXT,
  },
];
const OPTS = {
  machine: "galley",
  store: "bakery-store",
  sessions: [{ pid: 4207, account: "pastry" }],
  accounts: [{ name: "pastry", dir: "/srv/codex-pastry" }],
  home: "/home/baker",
};

describe("presenceFacts", () => {
  it("gives one fact per row with the id, run, tool, model, account, store and presence", () => {
    const [claude, codex] = presenceFacts(ROWS, "bakery", OPTS);
    expect(claude.key).toBe("bakery/ovens");
    expect(claude.fact).toMatchObject({
      id: "galley/bakery/ovens",
      run: "run-aa11",
      tool: "claude",
      model: "opus",
      account: "pastry",
      store: "bakery-store",
      presence: "working",
      userAt: "2026-12-01T08:59:00.000Z",
    });
    expect(codex.fact).toMatchObject({
      id: "galley/bakery/proofing",
      run: "thread-77",
      tool: "codex",
      account: "pastry",
      presence: "idle",
    });
  });

  it("gives a null account for a Codex row whose config dir matches no account", () => {
    const [codex] = presenceFacts([{ ...ROWS[1], configDir: "/srv/elsewhere" }], "bakery", OPTS);
    expect(codex.fact.account).toBeNull();
  });

  it("gives a null account for a Codex row with no config dir, even with a ~/.claude account", () => {
    const opts = { ...OPTS, accounts: [{ name: "home", dir: "~/.claude" }] };
    const [codex] = presenceFacts([{ ...ROWS[1], configDir: null }], "bakery", opts);
    expect(codex.fact.account).toBeNull();
  });
});

describe("fleet_read.session_list", () => {
  /** @type {any} */ let db;
  /** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
  /** @type {string} */ let dir;
  beforeAll(async () => {
    dir = tempDir("presence-facts");
    hub = await freshHub(join(dir, "hub"));
    db = await connect(hub.url);
  });
  afterAll(async () => {
    await db?.end();
    await hub?.drop();
    removeTemp(dir);
  });
  const publish = (facts) => OPS["facts.publish"](db, { machine: "galley", facts, ttlSec: 60 });
  const list = () =>
    db.query(
      "select machine, id, tool, model, live_model, account, presence from fleet_read.session_list order by id",
    );

  it("lists both sessions with the machine, and drops a removed one at the next publish", async () => {
    const facts = presenceFacts(ROWS, "bakery", OPTS);
    await publish(facts);
    const rows = await list();
    expect(rows.map((r) => [r.machine, r.id, r.tool, r.presence])).toEqual([
      ["galley", "galley/bakery/ovens", "claude", "working"],
      ["galley", "galley/bakery/proofing", "codex", "idle"],
    ]);
    // A row with none, as an older release's fact: null, never the record's.
    expect(rows.map((r) => [r.model, r.live_model])).toEqual([
      ["opus", "claude-opus-5-6"],
      ["gpt-5", null],
    ]);
    await publish(facts.slice(1));
    expect((await list()).map((r) => r.id)).toEqual(["galley/bakery/proofing"]);
  });
});
