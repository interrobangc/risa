// `risa tidy` and a moved checkout's sent ask files (fleet-state-3-5 slice 5): the pure
// sorter's `asks` findings, then tidy-cli.ts on a throwaway checkout whose asks folder the
// move marks on one hub (freshHub: a test Postgres database, else a `pglite:` folder;
// RISA_HUB_URL), and a dead one. The move runs in process; the mark and the files are then
// set back in time (the command takes no clock). Each step waits for the last (a PGlite
// folder opens in one process at a time). All projects and
// asks are fictional.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { moveAsks } from "../attention/asks-import.ts";
import { IMPORTING, ON_HUB } from "../attention/asks-store.ts";
import { createAsk } from "../attention/door.ts";
import { updateMarker } from "../attention/asks-store.ts";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { connect } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { tidy } from "../build/tidy.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./tidy-cli.ts", import.meta.url).pathname;
const ASK_MJS = new URL("./ask-front.ts", import.meta.url).pathname;
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const DAY = 86_400_000;
// Its slowest case took 19.3 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(60_000);

describe("tidy's asks findings", () => {
  const dir = "/fixture/.loops/.asks";

  it("gives none for no or empty sentAsks, one safe finding for what may go, one ask finding per kept file", () => {
    const asksOf = (/** @type {any} */ facts) => {
      const { safe, ask } = tidy(facts);
      return [...safe, ...ask].filter((f) => f.kind === "asks");
    };
    expect(asksOf({})).toEqual([]);
    expect(asksOf({ sentAsks: { dir, go: [], kept: [], age: "2d" } })).toEqual([]);

    const { safe, ask } = tidy({ sentAsks: { dir, go: ["a1", "a2"], kept: ["a3", "a5"], age: "2d" } });
    expect(safe).toEqual([expect.objectContaining({ kind: "asks", target: dir, kept: ["a3", "a5"] })]);
    expect(safe[0].why).toContain("2 ask files");
    expect(ask.map((f) => [f.kind, f.target])).toEqual([
      ["asks", `${dir}/a3.json`],
      ["asks", `${dir}/a5.json`],
    ]);

    const only = tidy({ sentAsks: { dir, go: [], kept: ["a4"], age: "2d" } });
    expect(only.safe).toEqual([]);
    expect(only.ask.map((f) => f.target)).toEqual([`${dir}/a4.json`]);
  });
});

describe("tidy-cli.ts and a moved asks folder", () => {
  const root = realpathSync(tempDir("tidy-asks-"));
  let hub = "";
  let dropHub = async () => {};
  afterAll(() => dropHub());
  let cases = 0;
  let sessions = 0;
  /** @type {Record<string, string | undefined>} */
  let base = {};

  beforeAll(async () => {
    ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
    const bin = join(root, "bin");
    for (const d of [bin, join(root, "home"), join(root, "stack-state")]) mkdirSync(d, { recursive: true });
    // No process works anywhere; no notifier pops up.
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    for (const f of ["lsof", "osascript"]) chmodSync(join(bin, f), 0o755);
    const env = {
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: join(root, "home", "machine.json"),
      RISA_HUB_URL: hub,
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_ASKS_DIR: join(root, "no-asks"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_ASK_NOTIFY: "",
    };
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    base = {
      ...process.env,
      ...env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      RISA_JOBS_DIR: join(root, "jobs"),
      RISA_LEASE_ROOT: join(root, "leases"),
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      SAMPLE_STACK_LOG: join(root, "stack.log"),
    };
  }, scaledWait(120_000));
  afterAll(() => {
    vi.unstubAllEnvs();
    removeTemp(root);
  });

  /**
   * A main checkout of its own project at root/<name>, its asks folder moved to the hub two
   * days ago with the files ASKED (each written three days ago); returns its paths and env.
   */
  function checkout(/** @type {string[]} */ asked, { dirName = "" } = {}) {
    const name = `pantry${++cases}`;
    const main = join(root, name);
    mkdirSync(main, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    const git = (/** @type {string[]} */ a) => execFileSync("git", ["-C", main, ...a], { stdio: "pipe" });
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["config", "commit.gpgsign", "false"]);
    const config = stubHookConfig(main);
    writeFileSync(
      config,
      `${JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), name }, null, 2)}\n`,
    );
    fixtureTierData(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "chore: init"]);
    const dir = dirName ? join(root, dirName, ".loops", ".asks") : join(main, ".loops", ".asks");
    mkdirSync(dir, { recursive: true });
    if (dirName) writeFileSync(join(root, dirName, "risa.json"), readFileSync(config));
    for (const text of asked)
      createAsk(dir, {
        kind: "question",
        topic: "tidy",
        session: `prd-tidy-${++sessions}`,
        text,
        options: ["yes"],
      });
    expect(moveAsks(dir, { home: true, jobRelease: () => null })).toMatchObject({ moved: true });
    const now = Date.now();
    updateMarker(dir, (m) => ({ ...m, at: new Date(now - 2 * DAY).toISOString() }));
    for (const f of files(dir)) utimesSync(join(dir, f), new Date(now - 3 * DAY), new Date(now - 3 * DAY));
    mkdirSync(join(dir, "archive"));
    writeFileSync(join(dir, "archive", "a1.json"), '{"id":"a1","text":"Old."}\n');
    mkdirSync(join(dir, ".queue"));
    writeFileSync(join(dir, ".queue", "q1.json"), '{"key":"k"}\n');
    const env = { ...base, RISA_MAIN: main, RISA_CONFIG: config, RISA_ASKS_DIR: dirName ? dir : "" };
    return { name, main, dir, env };
  }

  const files = (/** @type {string} */ dir) =>
    readdirSync(dir)
      .filter((n) => /^a\d+\.json$/.test(n))
      .sort((x, y) => Number(x.slice(1, -5)) - Number(y.slice(1, -5)));
  /** The folder's other contents, which tidy never touches. */
  const others = (/** @type {string} */ dir) =>
    ["archive/a1.json", ".queue/q1.json", ON_HUB].map(
      (f) => existsSync(join(dir, f)) && readFileSync(join(dir, f), "utf8"),
    );
  const run = (
    /** @type {Record<string, string | undefined>} */ env,
    /** @type {string[]} */ args,
    cwd = env.RISA_MAIN,
  ) => runGroup(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env });
  const ok = (/** @type {Record<string, string | undefined>} */ env, /** @type {string[]} */ args) => {
    const r = run(env, args);
    if (r.status !== 0) throw new Error(`tidy ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return String(r.stdout);
  };
  /** `risa asks` for DIR, on a fixed clock. */
  const askList = (/** @type {Record<string, string | undefined>} */ env, /** @type {string} */ dir) => {
    const clock = join(root, "clock");
    return String(
      runGroup(process.execPath, [ASK_MJS, "asks"], {
        encoding: "utf8",
        env: { ...env, RISA_ASKS_DIR: dir, RISA_CLOCK_FILE: clock },
      }).stdout,
    );
  };
  /** The texts of the tidy reports on the hub for PROJECT. */
  const reports = (/** @type {string} */ project) =>
    (hubCall("asks.list", { project, archived: true }, { env: { ...process.env, RISA_HUB_URL: hub } }) ?? [])
      .filter((/** @type {any} */ r) => r.ask?.session === "tidy")
      .map((/** @type {any} */ r) => r.ask.text);

  it(
    "lists the folder as safe and deletes nothing; --yes deletes the sent files, leaves the rest and `risa asks` unchanged",
    () => {
      const { dir, env } = checkout(["Rye?", "Spelt?"]);
      const listed = JSON.parse(ok(env, ["--json"]));
      expect(listed.safe.filter((/** @type {any} */ f) => f.kind === "asks")).toEqual([
        expect.objectContaining({ target: dir, why: "2 ask files sent to the hub, moved 2d ago" }),
      ]);
      expect(ok(env, [])).toContain(`asks      ${dir} (2 ask files sent to the hub, moved 2d ago)`);
      expect(files(dir)).toEqual(["a1.json", "a2.json"]);

      writeFileSync(join(root, "clock"), `${Math.floor(Date.now() / 1000)}\n`);
      const shown = askList(env, dir);
      expect(shown).toContain("Rye?");
      const before = others(dir);
      expect(ok(env, ["--yes"])).toMatch(/^removed asks .* \(2 sent ask files\)$/m);
      expect(files(dir)).toEqual([]);
      expect(others(dir)).toEqual(before);
      expect(askList(env, dir)).toBe(shown);
    },
    CASE_MS,
  );

  it(
    "keeps a file written after it was sent and one the hub lacks, and keeps one standing report of the first",
    async () => {
      const { name, dir, env } = checkout(["Oats?", "Barley?", "Millet?"]);
      utimesSync(join(dir, "a3.json"), new Date(Date.now() - DAY), new Date(Date.now() - DAY));
      const db = await connect(hub);
      try {
        await db.query("delete from asks where project = $1 and id = 'a2'", [name]);
      } finally {
        await db.end();
      }
      const listed = JSON.parse(ok(env, ["--json"]));
      expect(
        listed.ask
          .filter((/** @type {any} */ f) => f.kind === "asks")
          .map((/** @type {any} */ f) => f.target),
      ).toEqual([join(dir, "a3.json")]);

      const out = ok(env, ["--yes"]);
      expect(out).toMatch(/^removed asks .* \(1 sent ask file\)$/m);
      expect(out).toContain(`kept ${join(dir, "a2.json")}`);
      expect(files(dir)).toEqual(["a2.json", "a3.json"]);
      expect(reports(name).filter((t) => t.includes(join(dir, "a3.json")))).toHaveLength(1);

      // The same ask list again: the standing report covers it, nothing new is filed (RISA-2112).
      ok(env, ["--yes"]);
      expect(files(dir)).toEqual(["a2.json", "a3.json"]);
      expect(reports(name).filter((t) => t.includes(join(dir, "a3.json")))).toHaveLength(1);
    },
    CASE_MS,
  );

  it(
    "leaves the files while a live move holds the folder or the hub is down, neither a failure",
    () => {
      const { dir, env } = checkout(["Malt?"]);
      writeFileSync(join(dir, IMPORTING), `${process.pid} live`);
      expect(ok(env, ["--yes"])).toMatch(/: a move is running: left for the next run$/m);
      expect(files(dir)).toEqual(["a1.json"]);
      rmSync(join(dir, IMPORTING));
      expect(ok({ ...env, RISA_HUB_URL: DEAD }, ["--yes"])).toMatch(
        /: the hub can't be read: left for the next run$/m,
      );
      expect(files(dir)).toEqual(["a1.json"]);
    },
    CASE_MS,
  );

  it(
    "reads and clears the folder RISA_ASKS_DIR names, not the main checkout's",
    () => {
      const { main, dir, env } = checkout(["Bran?"], { dirName: "elsewhere" });
      mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
      writeFileSync(join(main, ".loops", ".asks", "a1.json"), '{"id":"a1","text":"Mine."}\n');
      expect(ok(env, ["--yes"])).toMatch(/^removed asks .*elsewhere.* \(1 sent ask file\)$/m);
      expect(files(dir)).toEqual([]);
      expect(files(join(main, ".loops", ".asks"))).toEqual(["a1.json"]);
    },
    CASE_MS,
  );
});
