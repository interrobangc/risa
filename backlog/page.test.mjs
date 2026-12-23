// Backlog against its page (PAGE.md, RISA-4799): the door exports what seal.json lists and no more,
// and loads with require(); no module here names what backlog must never know; and no other code
// names a backlog file by hand, reads its text, or runs a module of it but those listed below and in
// seal.json's `entries`.
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup } from "../loops/test-support/test-temp.mjs";
import * as door from "./door.ts";

const HERE = import.meta.dirname;
const ROOT = join(HERE, "..");
/** @type {{ entries: string[], exports: string[], temporary: Record<string, string> }} */
const seal = JSON.parse(readFileSync(join(HERE, "seal.json"), "utf8"));

/** TEXT with its comments blanked: prose may name anything. @param {string} text */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)(\/\/|#(?![!{])).*$/gm, "");

/** An ask's, a message's or a mailbox's module, a lane or the pick. */
const NEVER = [
  /asks\/[\w-]+\.ts/g,
  /\b(?:asks?|messages?|mailbox\w*)\.(?:ts|mjs)\b/g,
  /\bmailbox(?:es)?\b/gi,
  /\blanes?\b/gi,
  /\bthe pick\b/gi,
];
/** @param {string} text */
const neverWords = (text) => NEVER.flatMap((re) => code(text).match(re) ?? []);
/** The one module that may name lanes, for good: a rank keeps the number and never reads it (PAGE.md). */
const KEPT = "ranks.ts";

/** A backlog file named by hand, or its text read. */
const BY_HAND =
  /plans\/(?:backlog|inbox|backlog-archive)\.md|\bbacklog-archive\.md|\bbacklog-on-hub\.json|\.backlog-queue\b/g;
const TEXT_READ =
  /\b(?:backlogTexts?|archiveText|parseRegistry|archivedRowsOf|parseInbox|newInboxEntries)\s*\(/g;
/** A backlog module's path, the door's own apart, or its command's file however its path is built. */
const MODULE_PATH = /\bbacklog\/(?!door\.ts|backlog\.mjs)[\w/-]+\.(?:ts|mjs)\b|\bbacklog\.mjs\b/g;
/** @param {string} text */
const outsideWords = (text) => [BY_HAND, TEXT_READ, MODULE_PATH].flatMap((re) => code(text).match(re) ?? []);

/** Who names a backlog file by hand: which, and why. @type {Record<string, [string[], string]>} */
const BY_NAME = {
  "loops/config/setup.ts": [
    ["plans/backlog-archive.md", "plans/backlog.md", "plans/inbox.md"],
    "it writes a new project's first files",
  ],
  "loops/config/config.ts": [["backlog-archive.md"], "it declares the paths"],
};
/** Who names a module here but the door: which, and why, or until which part. @type {Record<string, [string[], string]>} */
const OUTSIDE = {
  "loops/sessions/standing-prompt.ts": [
    ["backlog/inbox/inbox-store-cli.ts"],
    "it runs the store's own command",
  ],
  "loops/shared/lib.sh": [["backlog/inbox/inbox-merge.ts"], "a sync merges the trunk's inbox"],
};

/** A check that lists a module here by path and never runs it. @type {Record<string, [string[], string]>} */
const LISTED = {
  "loops/checks/model-names.ts": [["backlog/ranks.ts"], "it lists the files that may name a model"],
};

/** The code files outside backlog/, no test nor a test's helper. */
const outside = () =>
  String(
    runGroup("git", ["-C", ROOT, "ls-files", "-co", "--exclude-standard", "loops", "ci", "release", "bin"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }).stdout,
  )
    .split("\n")
    .filter((f) => /\.(ts|mjs|sh)$|^bin\//.test(f))
    .filter(
      (f) => !/\.test\.|\/test-|-fixture\.|\/test-support\/|(sample|fixture)-project\/|\.d\.m?ts$/.test(f),
    );

/** The tests outside backlog/ and what they share: they use the door, or a helper made for tests. */
const outsideTests = () =>
  String(
    runGroup("git", ["-C", ROOT, "ls-files", "-co", "--exclude-standard", "loops", "ci", "release"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }).stdout,
  )
    .split("\n")
    .filter((f) => /\.test\.mjs$|\/test-|-fixture\.|\/test-support\//.test(f));
/** The one helper that hands them the parsers. */
const TEXT_HELPER = "loops/test-support/backlog-text.ts";
/** An import, or a mock, of a module here but the door and a test's helper. */
const PAST_DOOR = /(?:from|import\(|mock\()\s*"(?:\.\.\/)+backlog\/(?!door\.ts"|test-)[^"]+"/g;

describe("backlog's page", () => {
  it("lists every name the door exports, and none it doesn't", () => {
    const listed = [...seal.exports, ...Object.keys(seal.temporary)];
    expect(Object.keys(door).sort()).toEqual(listed.sort());
  });

  it("the door loads with require(), and so does what it loads on a call", () => {
    const require = createRequire(import.meta.url);
    expect(Object.keys(require("./door.ts")).sort()).toEqual(Object.keys(door).sort());
    for (const m of ["./tick-read.ts", "./report-filing.ts", "./notices.ts"])
      expect(() => require(m), m).not.toThrow();
  });

  it("finds a forbidden word in code, and none in a comment or inside another word", () => {
    expect(neverWords('import { send } from "../loops/asks/message.ts";')).toContain("asks/message.ts");
    expect(neverWords("const lanes = 2; // the pick")).toEqual(["lanes"]);
    expect(neverWords("/** a mailbox */ planes(tasks)")).toEqual([]);
  });

  it("is kept by every module: none names what backlog must never know", () => {
    const modules = readdirSync(HERE, { recursive: true })
      .map(String)
      .filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\.mjs$|(^|\/)test-/.test(f));
    const found = modules.filter((f) => neverWords(readFileSync(join(HERE, f), "utf8")).length);
    expect(modules).toEqual(expect.arrayContaining(["door.ts", "inbox/origin.ts", "moves/backlog-moves.ts"]));
    expect(found).toEqual([KEPT]);
    expect(new Set(neverWords(readFileSync(join(HERE, KEPT), "utf8")))).toEqual(new Set(["lanes"]));
  });

  it("finds a backlog file named by hand, a text read and a module's path, and not the door's", () => {
    expect(outsideWords('const F = "plans/backlog.md";')).toEqual(["plans/backlog.md"]);
    expect(outsideWords("parseRegistry(text)")).toHaveLength(1);
    expect(outsideWords('join(HERE, "../../backlog/backlog.mjs")')).toEqual(["backlog.mjs"]);
    expect(outsideWords("node backlog/inbox/inbox-merge.ts")).toEqual(["backlog/inbox/inbox-merge.ts"]);
    expect(outsideWords('from "../../backlog/door.ts"; // backlog/items.ts')).toEqual([]);
  });

  it("is kept by the tests outside: none imports past the door but the one helper", () => {
    expect('from "../../backlog/items.ts"; from "../../backlog/door.ts"'.match(PAST_DOOR)).toHaveLength(1);
    const past = outsideTests().filter((f) => readFileSync(join(ROOT, f), "utf8").match(PAST_DOOR));
    expect(past).toContain(TEXT_HELPER);
    // Each writes a stand-in repo's files, and imports none.
    const written = past.filter((f) => !/^loops\/(?:checks|test-support)\/.*\.test\.mjs$/.test(f));
    expect(written).toEqual([TEXT_HELPER]);
  });

  it("is kept by all other code: none names its files or modules, but those listed with a reason", () => {
    /** @type {Record<string, string[]>} */
    const byName = {};
    /** @type {Record<string, string[]>} */
    const byModule = {};
    for (const f of outside()) {
      const words = [...new Set(outsideWords(readFileSync(join(ROOT, f), "utf8")))].sort();
      const modules = words.filter((w) => /\.(ts|mjs)$/.test(w));
      const names = words.filter((w) => !modules.includes(w));
      if (modules.length) byModule[f] = modules.map((m) => (m === "backlog.mjs" ? `backlog/${m}` : m));
      if (names.length) byName[f] = names;
    }
    const listed = (/** @type {Record<string, [string[], string]>} */ list) =>
      Object.fromEntries(Object.entries(list).map(([f, [words]]) => [f, words]));
    expect(byName).toEqual(listed(BY_NAME));
    expect(byModule).toEqual(listed({ ...OUTSIDE, ...LISTED }));
    expect([...new Set(Object.values(listed(OUTSIDE)).flat())].sort()).toEqual(seal.entries);
  });
});
