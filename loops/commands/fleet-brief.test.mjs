// The fleet brief (fleet-brief.ts, RISA-794): the basis, the due rule and the prompt as
// unit cases, and `risa fleet brief` through the fleet's front (in this process, the first run and one
// on changed digests as processes of their own) against a temp bare repo standing in
// for the inbox store, with a stub Claude CLI (RISA_CLAUDE_BIN) that records its arguments
// and input. A temp machine config, usage folder and clone folders per machine; never
// ~/.risa, never a real Claude. All projects, machines and items are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { chmodSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { storeFor } from "../store/private-store-write.ts";
import {
  BRIEF_FILE,
  LEDGER_FILE,
  PROMPT_ITEMS,
  LEDGER_MAX_BYTES,
  PROMPT_MAX_BYTES,
  RANKS_FILE,
  basisOf,
  briefDue,
  briefPrompt,
  parseBrief,
  renderBrief,
  writeBrief,
} from "./fleet-brief.ts";
import { digestOf } from "../fleet/fleet-digest.ts";
import { markStalled } from "../usage/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { freshHub, setDigest } from "../test-support/test-hub.ts";
import { HubDown } from "../store/hub-db.ts";
import { listHubRecords } from "../store/hub-kinds.ts";

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../../backlog/test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../../backlog/test-backlog-inproc.mjs");
afterAll(inProcHub());

const NOW = Date.parse("2026-11-29T12:00:00Z");

/** A fictional project's digest. */
const digest = (
  /** @type {string} */ project,
  { now = NOW, fiveHour = 40, state = "planned", items = 3 } = {},
) =>
  digestOf({
    project,
    machine: "mac-a",
    account: "personal",
    release: "0.9.1",
    now,
    facts: {
      rows: [
        { topic: `${project}-1`, state: "running", flags: [], after: [], waiting: 2 },
        { topic: `${project}-2`, state, flags: [], after: [`${project}-1`], waiting: 1 },
      ],
      asks: [
        {
          id: `${project}-a7`,
          kind: "question",
          topic: `${project}-2`,
          text: "Which shelf takes the jars?",
          options: ["top shelf", "bottom shelf"],
          recommended: "top shelf",
          askedAt: new Date(now - 60_000).toISOString(),
          defaultAt: new Date(now + 20 * 60_000).toISOString(),
        },
      ],
      paused: false,
      drain: { state: "normal" },
      caps: { prds: 3 },
    },
    choice: { action: "start", topic: `${project}-2`, why: "a slot is free" },
    usage: {
      known: true,
      fiveHour: { percent: fiveHour },
      sevenDay: { percent: 12 },
      resetsAt: now + 3_600_000,
    },
    items: Array.from({ length: items }, (_, i) => ({
      id: `SAMPLE-${i + 1}`,
      type: "chore",
      title: `Sweep shelf ${i + 1}`,
      status: "triaged",
      prd: "",
    })),
    charter: project === "bakery" ? "Bread before the holidays." : null,
  });

/** PREFS as the ledger's file. */
const ledgerOf = (/** @type {any[]} */ prefs) => JSON.stringify({ v: 1, seq: prefs.length, prefs });
/** The ledger's JSON in PROMPT, which must hold it whole. */
const ledgerIn = (/** @type {string} */ prompt) => /^\{"prefs":\[[^]*?\]\}$/m.exec(prompt)?.[0] ?? "{}";
const prefsIn = (/** @type {string} */ prompt) => JSON.parse(ledgerIn(prompt)).prefs;

describe("basisOf", () => {
  const base = { bakery: digest("bakery"), orchard: digest("orchard") };
  const b0 = basisOf(base, { ranksText: null, ledgerText: '{"v":1}' });

  it("is unchanged by a new `at` and a new usage percent", () => {
    const later = { bakery: digest("bakery", { now: NOW + 600_000 }), orchard: digest("orchard") };
    // A later digest moves its asks' times too: keep them to test `at` alone.
    later.bakery.asks = base.bakery.asks;
    expect(later.bakery.at).not.toBe(base.bakery.at);
    expect(basisOf(later, { ledgerText: '{"v":1}' })).toBe(b0);
    const used = { bakery: digest("bakery", { fiveHour: 91 }), orchard: digest("orchard") };
    expect(used.bakery.usage?.fiveHour).toBe(91);
    expect(basisOf(used, { ledgerText: '{"v":1}' })).toBe(b0);
  });

  it("moves for a row's state, a new ask, an item's status, a charter edit and the ledger's text", () => {
    const moved = (/** @type {(d: any) => void} */ edit, ledgerText = '{"v":1}') => {
      const d = structuredClone(base);
      edit(d);
      return basisOf(d, { ledgerText });
    };
    expect(moved((d) => (d.bakery.rows[1].state = "running"))).not.toBe(b0);
    expect(moved((d) => d.orchard.asks.push({ ...d.orchard.asks[0], id: "orchard-a9" }))).not.toBe(b0);
    expect(moved((d) => (d.bakery.items.list[0].status = "in-progress"))).not.toBe(b0);
    expect(moved((d) => (d.bakery.charter.text = "Bread after the holidays."))).not.toBe(b0);
    expect(moved(() => {}, '{"v":1,"prefs":[]}')).not.toBe(b0);
    expect(moved(() => {})).toBe(b0);
  });
});

describe("briefDue", () => {
  const stored = {
    v: /** @type {const} */ (1),
    at: "x",
    machine: "mac-a",
    model: "opus",
    basis: "b1",
    text: "t",
  };
  it("answers none, changed, forced and null", () => {
    expect(briefDue(null, "b1")).toBe("none");
    expect(briefDue(stored, "b2")).toBe("changed");
    expect(briefDue(stored, "b1", { force: true })).toBe("forced");
    expect(briefDue(stored, "b1")).toBe(null);
  });
});

describe("parseBrief", () => {
  it("reads its own render, an absent file as null, and refuses another version", () => {
    const b = {
      v: /** @type {const} */ (1),
      at: "x",
      machine: "mac-a",
      model: "opus",
      basis: "b",
      text: "t",
    };
    expect(parseBrief(renderBrief(b))).toEqual(b);
    expect(parseBrief(null)).toBe(null);
    expect(() => parseBrief('{"v":2,"text":"t","basis":"b"}')).toThrow(/version 2/);
    expect(() => parseBrief("{ no")).toThrow(/not JSON/);
  });
});

describe("briefPrompt", () => {
  const digests = { bakery: digest("bakery"), orchard: digest("orchard", { items: 50 }) };
  const prompt = briefPrompt({
    digests,
    ranksText: null,
    ledgerText: '{"v":1,"prefs":[{"id":"p1","text":"Bread first"}]}',
    previous: "## Needs you\n\nThe oven question on bakery.",
    now: NOW,
  });

  it("names each section, each project, an ask's options and recommendation, and the previous brief", () => {
    for (const h of [
      "## Needs you",
      "## Decided for you",
      "## Changed",
      "## Next and why",
      "## Not reporting",
    ])
      expect(prompt).toContain(h);
    expect(prompt.indexOf("## Needs you")).toBeLessThan(prompt.indexOf("## Decided for you"));
    expect(prompt).toContain("## Project bakery");
    expect(prompt).toContain("## Project orchard");
    expect(prompt).toContain('"top shelf"');
    expect(prompt).toContain('"bottom shelf"');
    expect(prompt).toContain('"recommended": "top shelf"');
    expect(prompt).toContain("fleet answer <project> <ask id> <option number>");
    expect(prompt).toContain("The oven question on bakery.");
    expect(prompt).toContain("Bread first");
    expect(prompt).toContain("You set no rank and answer no ask");
  });

  it("cuts each item list to 40 titles, saying so", () => {
    expect(prompt).toContain('"Sweep shelf 40"');
    expect(prompt).not.toContain('"Sweep shelf 41"');
    expect(prompt).toContain(`"shown": "the first ${PROMPT_ITEMS} of 50"`);
    expect(prompt).toContain(`the item lists of orchard, to their first ${PROMPT_ITEMS} titles`);
  });

  it("gives a long ledger's newest entries still in force, whole, and says how many it left out (RISA-5884)", () => {
    const at = "2026-12-01T09:00:00.000Z";
    const prefs = Array.from({ length: 400 }, (_, i) => ({
      ...{ id: `p${i + 1}`, text: `Order ${i + 1}: ${"flour ".repeat(100)}end`, scope: "all", at },
      droppedAt: i === 398 ? at : null,
    }));
    const ledgerText = ledgerOf(prefs);
    const long = briefPrompt({ digests, ledgerText, now: NOW });
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(PROMPT_MAX_BYTES);
    const given = prefsIn(long);
    const inForce = prefs.filter((p) => !p.droppedAt).reverse();
    const row = (/** @type {any} */ { id, scope, at: asked, text }) => ({ id, scope, at: asked, text });
    expect(given).toEqual(inForce.slice(0, given.length).map(row));
    // As many as its share holds: the next one, on a line of its own, would pass it.
    const next = Buffer.byteLength(`,\n${JSON.stringify(row(inForce[given.length]))}`);
    expect(Buffer.byteLength(ledgerIn(long))).toBeLessThanOrEqual(LEDGER_MAX_BYTES);
    expect(Buffer.byteLength(ledgerIn(long)) + next).toBeGreaterThan(LEDGER_MAX_BYTES);
    expect(long).toContain(`${inForce.length - given.length} older ones still in force`);
    // One too long by itself is cut, and says so.
    const huge = [prefs[0], { ...prefs[1], text: '"é'.repeat(PROMPT_MAX_BYTES) }];
    const one = briefPrompt({ digests, ledgerText: ledgerOf(huge), now: NOW });
    expect(prefsIn(one)).toEqual([expect.objectContaining({ id: "p2", cut: true })]);
    expect(Buffer.byteLength(ledgerIn(one))).toBeLessThanOrEqual(LEDGER_MAX_BYTES);
    // It no longer costs the projects their item lists.
    expect(long).toContain("Sweep shelf 40");
  });

  it("past the cap, drops the item lists first, saying so", () => {
    const many = Object.fromEntries(
      Array.from({ length: 18 }, (_, i) => [`farm${i}`, digest(`farm${i}`, { items: 40 })]),
    );
    const big = briefPrompt({ digests: many, now: NOW });
    expect(Buffer.byteLength(big)).toBeLessThanOrEqual(PROMPT_MAX_BYTES);
    expect(big).toContain("every project's item list (the counts stay)");
    expect(big).not.toContain("Sweep shelf");
    expect(big).toContain("## Project farm17");
  });

  it("cuts the projects' data, never the ledger, when all else is as short as it gets (RISA-5884)", () => {
    const many = Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => {
        const d = digest(`farm${i}`, { items: 1 });
        // Rows are never cut: these alone pass the cap.
        return [`farm${i}`, { ...d, rows: Array.from({ length: 200 }, () => d.rows).flat() }];
      }),
    );
    const at = "2026-12-01T09:00:00.000Z";
    const prefs = [1, 2, 3].map((i) => ({ id: `p${i}`, text: "é".repeat(3000), scope: "all", at }));
    const big = briefPrompt({ digests: many, ledgerText: ledgerOf(prefs), now: NOW });
    expect(Buffer.byteLength(big)).toBeLessThanOrEqual(PROMPT_MAX_BYTES);
    expect(big).not.toContain("## Project farm5\n");
    expect(prefsIn(big)).toEqual([expect.objectContaining({ id: "p3", text: prefs[2].text })]);
    expect(big).toContain("2 older ones still in force");
  });

  it("says there is no previous brief", () => {
    expect(briefPrompt({ digests, now: NOW })).toContain("None: this is the first brief.");
  });
});

// ---- the command -------------------------------------------------------------

const FLEET = fileURLToPath(new URL("./fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-brief-"));
afterAll(() => removeTemp(root));
const { url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub"));
afterAll(dropHub);
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

const remote = join(root, "store.git");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
const writer = storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "writer-clones") } });
const putDigest = (/** @type {string} */ project, /** @type {Record<string, any>} */ opts = {}) =>
  setDigest(hubUrl, digest(project, { now: Date.now(), ...opts }));
await putDigest("bakery");
await putDigest("orchard");

const main = join(root, "bakery");
mkdirSync(main, { recursive: true });
writeFileSync(
  join(main, "risa.json"),
  JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
);
const machineFile = join(root, "machine.json");
writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }] }));

// The stub: records each call's arguments and stdin; STUB_MODE fail exits 1, empty prints nothing.
const calls = join(root, "calls");
mkdirSync(calls);
const stub = join(root, "claude-stub");
writeFileSync(
  stub,
  `#!/bin/sh
n=$(ls "$STUB_CALLS" | grep -c '\\.args$')
printf '%s\\n' "$@" > "$STUB_CALLS/$n.args"
cat > "$STUB_CALLS/$n.stdin"
case "$STUB_MODE" in
  fail) echo "the stub refuses" >&2; exit 1 ;;
  empty) exit 0 ;;
esac
printf '## Needs you\\n\\nbakery-a7: which shelf.\\n\\n## Changed\\n\\nWrite %s.\\n' "$n"
`,
);
chmodSync(stub, 0o755);
const callCount = () => readdirSync(calls).filter((f) => f.endsWith(".args")).length;

const usage = join(root, "usage");
mkdirSync(usage);
const { CLAUDE_CONFIG_DIR: _c, RISA_CLAUDE_CONFIG_DIR: _r, ...base } = process.env;
const env = {
  ...base,
  HOME: join(root, "home"),
  // The store's commits need a git identity: the temp HOME hides the user's (and CI's
  // \`git config --global\`), and git on Linux won't guess one from the host name.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
  RISA_MACHINE_CONFIG: machineFile,
  RISA_MACHINE_NAME: "mac-a",
  RISA_INBOX_STORE: join(root, "mac-a-clones"),
  RISA_HUB_URL: hubUrl,
  RISA_CLAUDE_BIN: stub,
  RISA_USAGE_DIR: usage,
  STUB_CALLS: calls,
};
/** The command as a process of its own. */
const briefChild = () => spawnSync("node", [FLEET, "--main", main, "brief"], { encoding: "utf8", env });
const brief = async (/** @type {string[]} */ args = [], over = {}) => {
  const how = { cwd: process.cwd(), env: { ...env, ...over } };
  const { status, out, err } = await runInProc(FLEET, ["--main", main, "brief", ...args], how);
  return { status, stdout: out, stderr: err };
};
/** The brief as the hub holds it. */
const stored = () => {
  const [row] = listHubRecords({ kind: "fleet-brief", env });
  return parseBrief(row ? JSON.stringify(row.record) : null);
};

describe("risa fleet brief", () => {
  it("writes the first brief with one stub run (Sonnet, no tools, the prompt on stdin)", async () => {
    const r = briefChild();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(callCount()).toBe(1);
    const args = readFileSync(join(calls, "0.args"), "utf8").split("\n");
    expect(args).toEqual([
      "-p",
      "--model",
      "sonnet",
      "--tools=",
      "--strict-mcp-config",
      "--no-session-persistence",
      // What the tender drops of Claude Code's unused load (RISA-1323).
      "--settings",
      expect.stringMatching(/^\{.*"disableClaudeAiConnectors":true.*\}$/),
      "",
    ]);
    const stdin = readFileSync(join(calls, "0.stdin"), "utf8");
    expect(stdin).toContain("## Project bakery");
    expect(stdin).toContain("## Project orchard");
    expect(stdin).toContain("None: this is the first brief.");
    const b = stored();
    expect(b).toMatchObject({
      v: 1,
      machine: "mac-a",
      model: "sonnet",
      text: expect.stringContaining("Write 0."),
    });
    expect(b?.basis).toMatch(/^[0-9a-f]{64}$/);
    expect(r.stdout.split("\n")[0]).toBe("brief written now on mac-a (no brief yet)");
    expect(r.stdout).toContain("bakery-a7: which shelf.");
  });

  it("writes again after one digest's row changes, with the previous brief in the prompt", async () => {
    await putDigest("orchard", { state: "running" });
    const r = briefChild();
    expect(r.status).toBe(0);
    expect(callCount()).toBe(2);
    expect(r.stdout.split("\n")[0]).toBe("brief written now on mac-a (the fleet changed since the last)");
    expect(readFileSync(join(calls, "1.stdin"), "utf8")).toContain("Write 0.");
    expect(stored()?.text).toContain("Write 1.");
  });

  it("--force writes with nothing changed", async () => {
    const r = await brief(["--force"]);
    expect(r.status).toBe(0);
    expect(callCount()).toBe(3);
    expect(r.stdout.split("\n")[0]).toBe("brief written now on mac-a (--force)");
    expect(stored()?.text).toContain("Write 2.");
  });

  it("a failing stub, and one that prints nothing, write nothing and exit 1 with the old text marked", async () => {
    const before = stored();
    for (const mode of ["fail", "empty"]) {
      const r = await brief(["--force"], { STUB_MODE: mode });
      expect(r.status).toBe(1);
      const line = r.stdout.split("\n")[0];
      expect(line).toMatch(
        mode === "fail"
          ? /^brief not written: .*failed \(.*exited 1: the stub refuses\).*out of date \(written \d+s ago on mac-a\)$/
          : /^brief not written: .*returned nothing.*out of date/,
      );
      expect(r.stdout).toContain("Write 2.");
      expect(stored()).toEqual(before);
    }
    expect(callCount()).toBe(5);
  });

  it("a limited drain state refuses without calling the stub", async () => {
    const limited = join(root, "usage-limited");
    mkdirSync(limited);
    markStalled(limited, "prd-bakery-1", { error: "limited", resetsAt: Date.now() + 3_600_000 });
    const r = await brief(["--force"], { RISA_USAGE_DIR: limited });
    expect(r.status).toBe(1);
    expect(r.stdout.split("\n")[0]).toMatch(
      /^brief not written: usage is limited \(.+\), and nothing runs a claude/,
    );
    expect(callCount()).toBe(5);
  });

  it("a run with nothing changed calls no stub and prints the stored text, on a second fictional machine too", async () => {
    const r = await brief([], { RISA_MACHINE_NAME: "mac-b", RISA_INBOX_STORE: join(root, "mac-b-clones") });
    expect(r.status).toBe(0);
    expect(callCount()).toBe(5);
    expect(r.stdout.split("\n")[0]).toMatch(/^brief written \d+s ago on mac-a .*nothing has changed since$/);
    expect(r.stdout).toContain("Write 2.");
  });

  it("the ranks and ledger records move the basis", async () => {
    writer.write(LEDGER_FILE, () => '{"v":1,"seq":1,"prefs":[]}\n', "ledger", { log: () => {} });
    writer.write(RANKS_FILE, () => '{"v":1,"seq":1,"ranks":[]}\n', "ranks", { log: () => {} });
    const r = await brief();
    expect(r.status).toBe(0);
    expect(callCount()).toBe(6);
    expect(readFileSync(join(calls, "5.stdin"), "utf8")).toContain('"prefs":[]');
  });

  it("a bad option is a usage error", async () => {
    expect((await brief(["--bogus"])).status).toBe(2);
  });
});

describe("the brief on the hub", () => {
  const hroot = realpathSync(tempDir("fleet-brief-hub-"));
  let url = "";
  let drop = async () => {};
  let oldUrl = "";
  let dropOld = async () => {};
  const bare = join(hroot, "store.git");
  const hubEnv = (/** @type {string} */ hub) => ({
    ...base,
    HOME: join(hroot, "home"),
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
    RISA_HUB_URL: hub,
    RISA_MACHINE_NAME: "mac-h",
    RISA_INBOX_STORE: join(hroot, "clones"),
  });
  const fleet = { store: bare, projects: { bakery: digest("bakery") }, outside: [], problems: [] };
  const go = (/** @type {Record<string, string>} */ env, force = false) =>
    writeBrief({
      fleet: /** @type {any} */ (fleet),
      main: hroot,
      env,
      now: NOW,
      force,
      run: () => "## Needs you\n\nNothing.\n",
      drain: { state: "normal", why: "" },
    });
  const gitRead = (/** @type {string[]} */ a) => execFileSync("git", a, { encoding: "utf8" }); // raw-child: one-shot git read
  const tip = () => gitRead(["-C", bare, "rev-parse", "main"]).trim();

  beforeAll(async () => {
    ({ url, drop } = await freshHub(join(hroot, "hub")));
    ({ url: oldUrl, drop: dropOld } = await freshHub(join(hroot, "old-hub"), undefined, { migrate: false }));
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]); // raw-child: one-shot git init
  });
  afterAll(async () => {
    await drop();
    await dropOld();
    removeTemp(hroot);
  });

  it("writes the brief as a hub record with no store commit, and deletes an old store file once", () => {
    const env = hubEnv(url);
    const store = storeFor(bare, { env });
    store.write(BRIEF_FILE, () => "{}\n", "old brief", { log: () => {} });
    const before = tip();
    const first = go(env);
    expect(first.wrote).toBe(true);
    const afterFirst = tip();
    expect(afterFirst).not.toBe(before); // the one deletion of the old file
    expect(store.read(BRIEF_FILE)).toBe(null);
    const [row] = listHubRecords({ kind: "fleet-brief", env });
    expect(row.key).toBe("fleet");
    expect(parseBrief(JSON.stringify(row.record))).toMatchObject({ text: first.text });
    expect(row.record.basis).toMatch(/^[0-9a-f]{64}$/);
    // Reads back, with its basis and text, through the writer's own reader.
    const again = go(env);
    expect(again.wrote).toBe(false);
    expect(again.text).toContain("Nothing.");
    const forced = go(env, true);
    expect(forced.wrote).toBe(true);
    expect(tip()).toBe(afterFirst); // no store commit, the file not touched again
  });

  it("a hub without the records table throws (its HubOld, as hub-kinds throws it: HubDown)", () => {
    expect(() => go(hubEnv(oldUrl))).toThrow(HubDown);
  });

  it("with no hub configured, the brief is the store file as today", () => {
    const env = { ...hubEnv(""), RISA_MACHINE_CONFIG: join(hroot, "none.json") };
    writeFileSync(env.RISA_MACHINE_CONFIG, JSON.stringify({ repos: [] }));
    const r = go(env, true);
    expect(r.wrote).toBe(true);
    expect(parseBrief(storeFor(bare, { env }).read(BRIEF_FILE))?.text).toContain("Nothing.");
  });
});
