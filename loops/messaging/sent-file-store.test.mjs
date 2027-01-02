// The sent files' folder (sent-file-store.ts), in a temp home.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { hashOf } from "./hub-pictures.ts";
import { MAX_FILE_BYTES, sentFileId } from "./hub-sent-files.ts";
import {
  dropStaged,
  dropStaleStaged,
  readStaged,
  sentFilesDir,
  stage,
  staleStaged,
  waiting,
} from "./sent-file-store.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WHO = { project: "bakery", name: "scout", machine: "galley", conversation: "talk" };

function home() {
  const HOME = testTempDir("sent-files-");
  const env = childEnv({ HOME, RISA_MACHINE_CONFIG: join(HOME, "machine.json") });
  const file = (/** @type {string} */ name, /** @type {string} */ text) => {
    const path = join(HOME, name);
    writeFileSync(path, text);
    return { path, size: text.length, sha256: hashOf(text) };
  };
  /** FILES sent at once DAYS ago, staged. */
  const send = (/** @type {any[]} */ files, entry = "e1", days = 0) => {
    const at = new Date(Date.now() - days * DAY).toISOString();
    return stage(WHO, { entry, at, caption: "fresh", files }, env);
  };
  const names = () => readdirSync(sentFilesDir(env)).sort();
  const staged = () => waiting(env).map((id) => readStaged(id, env));
  const age = (/** @type {string} */ name, /** @type {number} */ ms) => {
    const then = new Date(Date.now() - ms);
    utimesSync(join(sentFilesDir(env), name), then, then);
  };
  return { HOME, env, file, send, names, staged, age };
}

describe("a staged file", () => {
  it("is a whole copy, private, with its base name alone, and outlives its source; twice is once", () => {
    const { HOME, env, file, send, names, staged } = home();
    const loaf = file("loaf.png", "a loaf");
    expect(send([loaf])).toEqual([]);
    writeFileSync(loaf.path, "a bun");
    expect(send([loaf])).toEqual([]);
    rmSync(loaf.path);
    expect(staged()).toEqual([
      {
        ...WHO,
        entry: "e1",
        n: 0,
        at: expect.any(String),
        file: "loaf.png",
        size: 6,
        caption: "fresh",
        state: null,
        data: Buffer.from("a loaf").toString("base64"),
      },
    ]);
    const dir = sentFilesDir(env);
    expect(names()).toHaveLength(2);
    expect(names().map((n) => statSync(join(dir, n)).mode & 0o777)).toEqual([0o600, 0o600]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const n of names()) expect(readFileSync(join(dir, n), "utf8")).not.toContain(HOME);
    const [id] = waiting(env);
    dropStaged(String(id), env);
    expect([names(), readStaged(String(id), env)]).toEqual([[], null]);
  });

  it("that is gone, a folder, a pipe, changed or named by no full path is unreadable; one too big says so", () => {
    const { HOME, file, send, names, staged } = home();
    const changed = file("changed", "a loaf");
    writeFileSync(changed.path, "a bun!");
    mkdirSync(join(HOME, "folder"));
    runGroup("mkfifo", [join(HOME, "pipe")]);
    const big = file("big", "");
    truncateSync(big.path, MAX_FILE_BYTES + 1);
    const bare = (/** @type {string} */ path) => ({ path, size: null, sha256: null });
    const paths = [join(HOME, "gone"), join(HOME, "folder"), join(HOME, "pipe"), "changed"];
    send([changed, ...paths.map(bare), { ...big, sha256: null }]);
    const states = staged().map((s) => [s?.file, s?.state, s?.data]);
    expect(states.sort()).toEqual([
      ["big", "too-big", undefined],
      ["changed", "unreadable", undefined],
      ["changed", "unreadable", undefined],
      ["folder", "unreadable", undefined],
      ["gone", "unreadable", undefined],
      ["pipe", "unreadable", undefined],
    ]);
    expect(staged().find((s) => s?.file === "big")?.size).toBe(MAX_FILE_BYTES + 1);
    expect(names().filter((n) => !n.endsWith(".json"))).toEqual([]);
  });

  it("whose copy can't be saved still has its name told, as unreadable", () => {
    const { env, file, send, names, staged } = home();
    const loaf = file("loaf", "a loaf");
    const id = sentFileId({ ...WHO, entry: "e1", n: 0 });
    // A folder in the copy's place: it can't be put there.
    mkdirSync(join(sentFilesDir(env), `${id}.data`, "x"), { recursive: true });
    expect(send([loaf])).toEqual([expect.stringContaining("loaf: ")]);
    expect(names()).toEqual([`${id}.data`, `${id}.json`]);
    rmSync(join(sentFilesDir(env), `${id}.data`), { recursive: true });
    expect(staged()).toMatchObject([{ file: "loaf", state: "unreadable", size: 6 }]);
  });

  it("whose copy is gone asks for none past its days, and is unreadable before", () => {
    const { env, file, send, staged } = home();
    send([file("young", "a")], "e1", 13);
    send([file("old", "b")], "e2", 15);
    for (const id of waiting(env)) rmSync(join(sentFilesDir(env), `${id}.data`));
    const states = staged().map((s) => [s?.file, s?.state, s?.data]);
    expect(states.sort()).toEqual([
      ["old", null, undefined],
      ["young", "unreadable", undefined],
    ]);
  });
});

describe("what is stale", () => {
  it("is a copy after 14 days, what is said of it after 30, and what was cut short after an hour", () => {
    const { env, file, send, names, age } = home();
    send([file("loaf", "a loaf")]);
    const [id] = waiting(env);
    const [data, json] = [`${id}.data`, `${id}.json`];
    const half = `${id}.data.0a1b.part`;
    const lone = `${"0".repeat(32)}.data`;
    for (const name of [half, lone, "notes.txt"]) writeFileSync(join(sentFilesDir(env), name), "x");
    const stale = () =>
      staleStaged(env)
        .map((s) => s.path.slice(sentFilesDir(env).length + 1))
        .sort();
    const aged = (/** @type {number} */ ms) => {
      for (const name of names()) age(name, ms);
    };
    aged(0.9 * HOUR);
    expect(stale()).toEqual([]);
    aged(13.9 * DAY);
    expect(stale()).toEqual([half, lone].sort());
    aged(14.1 * DAY);
    expect(dropStaleStaged(env)).toBe(3);
    expect(names()).toEqual([json, "notes.txt"].sort());
    expect(data).not.toBe(json);
    aged(29.9 * DAY);
    expect([stale(), waiting(env)]).toEqual([[], [id]]);
    aged(30.1 * DAY);
    expect(dropStaleStaged(env)).toBe(1);
    expect(names()).toEqual(["notes.txt"]);
  });

  it("is nothing where no file was ever sent", () => {
    const { env } = home();
    expect([staleStaged(env), waiting(env)]).toEqual([[], []]);
  });
});
