// How `risa status` reads its sessions' liveness (commands/status-extra.ts sessionPass, RISA-4561):
// one `ps` for every recorded pid, shared by the parts of one child. Fictional records and a
// stand-in `ps` on PATH that logs its calls; no real .loops.
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { boundedTexts, sessionsPart } from "./status-extra.ts";
import { processOf } from "../sessions/sessions.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const H_MS = 60 * 60 * 1000;
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

/**
 * Ten un-ended records, one of them this process's, the rest naming pids no process has; `ps`
 * logs each call, then runs the real one, or fails when it BREAKS on a call for pids.
 */
const fixture = ({ breaks = false } = {}) => {
  const dir = testTempDir("status-ps-");
  const sessions = join(dir, ".loops", ".sessions");
  const bin = join(dir, "bin");
  mkdirSync(sessions, { recursive: true });
  mkdirSync(bin);
  const started = iso(/** @type {{ startedMs: number }} */ (processOf(process.pid)).startedMs);
  for (let i = 0; i < 10; i++)
    writeFileSync(
      join(sessions, `prd-alpha-${i}.json`),
      JSON.stringify({ pid: i ? 99_980 + i : process.pid, kind: "prd", topic: "alpha", started }),
    );
  const log = join(dir, "ps.log");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "ps"),
    `#!/bin/sh\necho "$*" >> '${log}'\n${breaks ? 'case "$*" in *"-p "*) exit 2 ;; esac\n' : ""}` +
      `PATH='${process.env.PATH}' exec ps "$@"\n`,
  );
  chmodSync(join(bin, "ps"), 0o755);
  const run = () =>
    boundedTexts({
      bound: scaledWait(60_000) / 1000,
      names: ["sessions", "workers", "live"],
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        RISA_SESSIONS_DIR: sessions,
        RISA_ASKS_DIR: join(dir, "asks"),
      },
    });
  // The process table's one `ps -A` aside: the calls that name pids.
  const probes = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.includes("-p "));
  return { run, probes };
};

describe("status reads its sessions' liveness in one pass (RISA-4561)", () => {
  it(
    "starts one ps for ten recorded sessions, whatever parts read them",
    async () => {
      const { run, probes } = fixture();
      const [table, , live] = await run();
      expect(table.match(/^prd-alpha-\d .* live /gm)).toHaveLength(1);
      expect(table.match(/^prd-alpha-\d .* ended /gm)).toHaveLength(9);
      expect(live).toBe("sessions live: 1\n");
      expect(probes()).toHaveLength(1);
    },
    scaledWait(90_000),
  );

  it(
    "reads no session as gone when ps fails",
    async () => {
      const { run, probes } = fixture({ breaks: true });
      const [table, , live] = await run();
      expect(probes().length).toBeGreaterThan(0);
      expect(table).not.toMatch(/ ended /);
      expect(live).toBe("sessions live: 10\n");
    },
    scaledWait(90_000),
  );
});

it("counts the day's ended sessions in one line when asked to, the older ones left out (RISA-4558)", () => {
  const now = Date.parse("2026-06-01T12:00:00Z");
  const ended = (/** @type {number} */ h) => ({
    kind: "slice",
    started: iso(now - 60 * H_MS),
    ended: iso(now - h * H_MS),
  });
  const records = [
    { name: "prd-alpha", record: { pid: 1, kind: "prd", started: iso(now - H_MS) } },
    { name: "slice-alpha-1", record: ended(2) },
    { name: "slice-alpha-2", record: ended(3) },
    { name: "slice-alpha-3", record: ended(48) },
    { name: "undated", record: { pid: 2, kind: "slice", started: iso(now - 900 * H_MS) } },
  ];
  const pass = { records, stateOf: () => /** @type {const} */ ({ state: "dead" }) };
  const out = sessionsPart(testTempDir("status-count-"), {
    now,
    pass,
    live: (r) => r.pid === 1,
    countEnded: true,
  });
  expect(out).toMatch(/^prd-alpha +prd +live/m);
  expect(out).not.toContain("slice-alpha");
  // Dead with no end on record: no telling when, so its row stays and it isn't counted.
  expect(out).toMatch(/^undated +slice +ended/m);
  expect(out).toMatch(/^2 ended in the last day/m);
});

describe("the parts that wait for the worktree table (RISA-4558)", () => {
  it(
    "run on the go line alone: a status that ended before it leaves them empty",
    async () => {
      const dir = testTempDir("status-go-");
      const sessions = join(dir, ".sessions");
      mkdirSync(sessions);
      const started = iso(Date.now() - H_MS);
      writeFileSync(
        join(sessions, "prd-alpha.json"),
        JSON.stringify({ pid: 99_980, kind: "prd", started, ended: started }),
      );
      const said = async (/** @type {string} */ words) => {
        writeFileSync(join(dir, "go"), words);
        const stdin = openSync(join(dir, "go"), "r");
        try {
          return await boundedTexts({
            bound: scaledWait(60_000) / 1000,
            names: ["live", "sessions"],
            late: ["sessions"],
            stdin,
            env: { ...process.env, RISA_SESSIONS_DIR: sessions, RISA_ASKS_DIR: join(dir, "asks") },
          });
        } finally {
          closeSync(stdin);
        }
      };
      const go = await said("go\n");
      expect(go[0]).toBe("sessions live: 0\n");
      expect(go[1]).toMatch(/^prd-alpha /m);
      expect(await said("")).toEqual(["sessions live: 0\n", ""]);
    },
    scaledWait(90_000),
  );

  it(
    "are not cut off for the wait, only for their own time",
    async () => {
      const script = join(testTempDir("status-wait-"), "parts.mjs");
      // Waits past the bound before its late part, as a long table makes it.
      writeFileSync(
        script,
        `const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
say({ start: "asks", pid: process.pid });
say({ name: "asks", text: "a" });
say({ wait: true });
setTimeout(() => { say({ start: "workers", pid: process.pid }); say({ name: "workers", text: "w" }); }, ${scaledWait(4_000)});
`,
      );
      const texts = await boundedTexts({
        bound: scaledWait(3_000) / 1000,
        script,
        names: ["asks", "workers"],
        late: ["workers"],
      });
      expect(texts).toEqual(["a", "w"]);
    },
    scaledWait(60_000),
  );
});
