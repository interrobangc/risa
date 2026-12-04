// The route table and its lookup (RISA-1902): the table held to this checkout's
// loops/prd.sh and bin/risa, read as text (every case label has an entry, and bin/risa's
// exceptions are named and are its only command words), the lookup's pure part, the record as
// bash's `read` splits it, and the lookup run as a command.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { loadMap } from "./context-map.mjs";
import { RECORD_FIELDS, findRoute, nearest, parseRecord, recordOf } from "./route.ts";
import { routes } from "./routes.ts";
import { runGroup } from "./test-temp.mjs";
import { NAME_ORDER, usage as usageText } from "./usage.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRD = readFileSync(join(ROOT, "loops/prd.sh"), "utf8");
const BIN = readFileSync(join(ROOT, "bin/risa"), "utf8");

/**
 * bin/risa's lines that are not routes of the table: a word with no arguments for one
 * that stays ahead of the pin or the lookup, and a word with the arguments that take
 * it for a line that depends on more than the command word.
 */
const EXCEPTIONS = [
  { word: "install", args: "", why: "goes ahead of the pin check" },
  { word: "--root", args: "", why: "prints the folder the pin resolved" },
  { word: "db", args: "migrate --db <url>", why: "a project CI's test hub database, no machine config" },
];

/** prd.sh's command case (the last `case $cmd in`): its top-level labels. */
function caseLabels() {
  const lines = PRD.split("\n");
  const start = lines.findLastIndex((l) => l === "case $cmd in");
  const labels = [];
  for (const line of lines.slice(start + 1)) {
    if (line === "esac") break;
    const m = /^ {2}([^\s#*(][^)]*)\)/.exec(line);
    if (m) labels.push(...m[1].split("|").map((w) => w.trim()));
  }
  return labels;
}

/** bin/risa's chain: each `${1:-} == <word>` test, and whether its line reads more arguments. */
function chainWords() {
  const out = [];
  for (const line of BIN.split("\n"))
    for (const m of line.matchAll(/\$\{1:-\} == ([^\s\]]+)/g))
      out.push({ word: m[1], args: /\$\{[2-9*@]|\$[*@2-9]/.test(line) });
  return out;
}

/** The usage text's entry words (loops/usage.ts), by cmd_usage's rule: an indent of 2 to 4, the first word. */
function usageWords() {
  const names = /** @type {import("./usage.ts").Names} */ (Object.fromEntries(NAME_ORDER.map((k) => [k, k])));
  const words = new Set();
  for (const line of usageText(names).split("\n")) {
    const ind = /^ */.exec(line)?.[0].length ?? 0;
    if (ind >= 2 && ind <= 4 && line.length > ind) words.add(line.slice(ind).split(" ")[0]);
  }
  return words;
}

describe("the route table", () => {
  it("covers prd.sh's case and bin/risa's chain, and names its exceptions", () => {
    const problems = [];
    const labels = caseLabels();
    const chain = chainWords();
    expect(labels).toContain("plan");
    expect(chain.map((c) => c.word)).toContain("install");
    for (const w of labels)
      if (!findRoute(w)) problems.push(`routes: no entry for prd.sh's "${w}" (add it to loops/routes.ts)`);
    for (const { word, args } of chain) {
      const exception = EXCEPTIONS.find((e) => e.word === word && !e.args === !args);
      if (exception) continue;
      if (args)
        problems.push(
          `routes: bin/risa's "${word}" line reads more than the command word (add it to EXCEPTIONS in loops/routes.test.mjs)`,
        );
      else if (!findRoute(word))
        problems.push(`routes: no entry for bin/risa's "${word}" (add it to loops/routes.ts, kind front)`);
      else if (findRoute(word)?.kind !== "front")
        problems.push(
          `routes: bin/risa starts "${word}" itself (make its entry in loops/routes.ts kind front)`,
        );
    }
    for (const e of EXCEPTIONS)
      if (!chain.some((c) => c.word === e.word && !c.args === !e.args))
        problems.push(
          `routes: exception "${e.word} ${e.args}" is gone from bin/risa (drop it from EXCEPTIONS)`,
        );
    for (const r of routes) {
      if (r.kind === "bash" && !labels.includes(r.name))
        problems.push(
          `routes: ${r.name} is bash but prd.sh has no arm for it (add the arm, or change its kind)`,
        );
      if (r.kind === "pass" && [r.name, ...r.spellings].some((w) => labels.includes(w)))
        problems.push(
          `routes: ${r.name} is pass but prd.sh still has an arm for it (remove the arm: the table starts it)`,
        );
      if (r.kind === "front" && [r.name, ...r.spellings].some((w) => labels.includes(w)))
        problems.push(
          `routes: ${r.name} is front but prd.sh still has an arm for it (remove the arm: bin/risa starts it from the table)`,
        );
    }
    expect(problems).toEqual([]);
  });

  it("holds each word once, existing files, defined contexts and help lines", () => {
    const problems = [];
    const seen = new Set();
    const contexts = new Set(loadMap(ROOT).contexts.map((c) => c.name));
    const usage = usageWords();
    for (const r of routes) {
      for (const w of [r.name, ...r.spellings]) {
        if (seen.has(w)) problems.push(`routes: "${w}" appears twice (keep one in loops/routes.ts)`);
        seen.add(w);
      }
      if (!existsSync(join(ROOT, r.file)))
        problems.push(`routes: ${r.name}'s file ${r.file} doesn't exist (fix its file in loops/routes.ts)`);
      if (!contexts.has(r.context))
        problems.push(
          `routes: ${r.name}'s context "${r.context}" isn't in docs/context-map.json (name a context it defines)`,
        );
      if (r.help === "lines" && !usage.has(r.name))
        problems.push(
          `routes: ${r.name} prints help lines but the usage text has none (add its line, or make its help "self")`,
        );
    }
    expect(problems).toEqual([]);
  });
});

describe("the lookup", () => {
  it("finds an entry by name and by spelling", () => {
    expect(findRoute("status")?.name).toBe("status");
    expect(findRoute("ls")?.name).toBe("status");
    expect(findRoute("--help")?.name).toBe("help");
    expect(findRoute("nosuch")).toBeUndefined();
  });

  it("names the nearest command, and none past the set distance", () => {
    expect(nearest("dco")).toBe("doc");
    expect(nearest("stauts")).toBe("status");
    expect(nearest("messags")).toBe("message");
    expect(nearest("zzzzzzzz")).toBeUndefined();
  });

  it("gives back every entry's fields from its record", () => {
    for (const r of routes) expect(parseRecord(recordOf(r))).toEqual(r);
  });

  it("refuses a value holding a separator or a newline", () => {
    for (const bad of ["a,b", "a\x1fb", "a\nb"])
      expect(() => recordOf({ ...routes[0], words: [bad] })).toThrow(/separator or newline/);
  });

  it("writes a record bash's read splits into the entry's fields", () => {
    const names = RECORD_FIELDS.join(" ");
    const script = `while IFS=$'\\x1f' read -r ${names}; do printf '%s\\n' ${RECORD_FIELDS.map((f) => `"$${f}"`).join(" ")}; done`;
    const r = runGroup("bash", ["--norc", "--noprofile", "-c", script], {
      input: routes.map((x) => `${recordOf(x)}\n`).join(""),
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    const flag = (/** @type {boolean} */ b) => (b ? "1" : "");
    const want = routes.flatMap((x) => [
      x.name,
      x.spellings.join(","),
      x.kind,
      x.context,
      x.file,
      x.runner,
      x.defaults.map((d) => `${d.name}=${d.dir}`).join(","),
      flag(x.passWord),
      x.words.join(","),
      x.main,
      x.help,
      flag(x.gone),
      flag(x.notices),
      flag(x.config),
    ]);
    expect(String(r.stdout).split("\n").slice(0, -1)).toEqual(want);
  });
});

describe("the lookup run as a command", () => {
  const run = (/** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(ROOT, "loops/route.ts"), ...args], { encoding: "utf8", limit: 30 });

  it("prints a known word's record on one line", () => {
    const r = run("doc");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${recordOf(/** @type {any} */ (findRoute("doc")))}\n`);
  });

  it("names the nearest command for an unknown word, exit 3", () => {
    const r = run("dco");
    expect(r.status).toBe(3);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("risa: unknown command 'dco' (nearest: doc); risa help lists them\n");
  });

  it("is a usage error with no word, exit 2", () => {
    expect(run().status).toBe(2);
  });
});
