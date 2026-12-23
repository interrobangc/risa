// Where the run log is (loops/shared/run-log-path.ts, RISA-5042): a reader of the main checkout's log
// finds it whatever sessions folder is set, and the log's own path follows the sessions folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runLogIn, runLogPath } from "./run-log-path.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import "../test-support/config-fixture.mjs";

const NAMED = { RISA_RUN_LOG: "/elsewhere/log.jsonl", RISA_SESSIONS_DIR: "/inbox/.sessions" };
const SESSIONS = { RISA_SESSIONS_DIR: "/inbox/.sessions" };

describe("the run log's path", () => {
  it("is RISA_RUN_LOG, else beside the sessions folder, else the main checkout's", () => {
    expect(runLogPath(NAMED, "/repo")).toBe("/elsewhere/log.jsonl");
    expect(runLogPath(SESSIONS, "/repo")).toBe("/inbox/.run-log.jsonl");
    expect(runLogPath({}, "/repo")).toBe("/repo/.loops/.run-log.jsonl");
  });

  it("in a checkout's folder is RISA_RUN_LOG, else that folder's, whatever the sessions folder", () => {
    expect(runLogIn(NAMED, "/repo/.loops")).toBe("/elsewhere/log.jsonl");
    for (const env of [SESSIONS, {}, { RISA_RUN_LOG: "" }])
      expect(runLogIn(env, "/repo/.loops")).toBe("/repo/.loops/.run-log.jsonl");
  });
});

describe("the readers of a checkout's log", () => {
  const LANDED =
    '{"time":"2026-03-01T10:00:00.000Z","kind":"land-end","topic":"garden","branch":"prd/garden","path":"pr","exit":0,"landed":true,"seconds":640}\n';
  const root = tempDir("run-log-readers-");
  afterAll(() => removeTemp(root));
  const main = join(root, "repo");
  const inbox = join(root, "inbox");
  const named = join(root, "named.jsonl");
  for (const dir of [join(main, ".loops"), inbox]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(main, ".loops", ".run-log.jsonl"), LANDED);
  writeFileSync(join(inbox, ".run-log.jsonl"), LANDED.repeat(2));
  writeFileSync(named, LANDED.repeat(3));
  const run = (/** @type {string} */ file, /** @type {string[]} */ args, /** @type {object} */ env) => {
    const r = runGroup(process.execPath, [join(import.meta.dirname, "..", file), ...args], {
      cwd: root,
      encoding: "utf8",
      env: childEnv({ RISA_MAIN: main, ...env }),
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };
  const sessions = { RISA_SESSIONS_DIR: join(inbox, ".sessions") };

  it.each([
    ["RISA_RUN_LOG", { ...sessions, RISA_RUN_LOG: named }, 3],
    ["the sessions folder alone", sessions, 1],
    ["neither", {}, 1],
  ])("read the file they read before, with %s", (_name, env, landings) => {
    const metrics = run("cost/metrics.ts", ["--main", main, "--json"], env);
    expect(JSON.parse(metrics).landings.count).toBe(landings);
    expect(Number(run("testing/lease-results.ts", ["mark", "browser"], env))).toBe(LANDED.length * landings);
  });
});
