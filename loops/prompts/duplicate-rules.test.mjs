// duplicate-rules.test.mjs: findDuplicates on fictional sources, then the repo-wide run
// against duplicate-rules-baseline.json (RISA-1935). A duplicate not in the baseline fails;
// a baseline entry no longer found fails (the list only shrinks). The baseline holds
// sources and a hash, never the text.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { briefRenders } from "../test-support/brief-renders.ts";
import { findDuplicates } from "./duplicate-rules.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BASELINE = fileURLToPath(new URL("./duplicate-rules-baseline.json", import.meta.url));

const SHARED = "Every baker must check the oven temperature before the first loaf goes onto the shelf today.";

/** The entries a duplicate list would put in the baseline. */
const entryOf = (d) => ({ sources: d.sources, hash: d.hash });
/** The comparison the repo-wide run makes: new duplicates and stale baseline entries. */
function compare(found, baseline) {
  const key = (e) => `${e.sources.join("+")}#${e.hash}`;
  const known = new Set(baseline.map(key));
  const seen = new Set(found.map((d) => key(entryOf(d))));
  return {
    added: found.filter((d) => !known.has(key(entryOf(d)))).map((d) => key(entryOf(d))),
    stale: baseline.map(key).filter((k) => !seen.has(k)),
  };
}

describe("findDuplicates", () => {
  it("finds a sentence shared by two sources", () => {
    const found = findDuplicates([
      { name: "a", text: `Intro. ${SHARED} Tail.` },
      { name: "b", text: `Other words. ${SHARED}` },
    ]);
    expect(found).toHaveLength(1);
    expect(found[0].sources).toEqual(["a", "b"]);
    expect(found[0].hash).toMatch(/^[0-9a-f]{10}$/);
  });

  it("ignores a shared sentence of 11 words", () => {
    const eleven = "One two three four five six seven eight nine ten eleven.";
    expect(
      findDuplicates([
        { name: "a", text: eleven },
        { name: "b", text: eleven },
      ]),
    ).toEqual([]);
    const twelve = "One two three four five six seven eight nine ten eleven twelve.";
    expect(
      findDuplicates([
        { name: "a", text: twelve },
        { name: "b", text: twelve },
      ]),
    ).toHaveLength(1);
  });

  it("ignores a sentence one source states twice", () => {
    expect(
      findDuplicates([
        { name: "a", text: `${SHARED}\n\n${SHARED}` },
        { name: "b", text: "Nothing." },
      ]),
    ).toEqual([]);
  });

  it("ignores case, backticks and punctuation", () => {
    const found = findDuplicates([
      { name: "a", text: SHARED },
      {
        name: "b",
        text: "**EVERY** baker must check the `oven` temperature, before the first loaf goes onto the shelf today!",
      },
    ]);
    expect(found).toHaveLength(1);
  });

  it("splits list items into their own sentences", () => {
    const found = findDuplicates([
      { name: "a", text: `- short item\n- ${SHARED}` },
      { name: "b", text: `- ${SHARED}` },
    ]);
    expect(found).toHaveLength(1);
  });
});

describe("the baseline comparison", () => {
  const found = findDuplicates([
    { name: "a", text: SHARED },
    { name: "b", text: SHARED },
  ]);
  it("fails a new duplicate", () => {
    expect(compare(found, []).added).toHaveLength(1);
  });
  it("fails a stale baseline entry", () => {
    const stale = compare([], found.map(entryOf));
    expect(stale.stale).toHaveLength(1);
  });
  it("passes when they match", () => {
    expect(compare(found, found.map(entryOf))).toEqual({ added: [], stale: [] });
  });
});

/** Every source the repo-wide run reads. */
function repoSources() {
  const out = [];
  const dir = (rel, ext) =>
    readdirSync(join(ROOT, rel))
      .filter((f) => f.endsWith(ext))
      .sort()
      .forEach((f) => out.push({ name: `${rel}/${f}`, text: readFileSync(join(ROOT, rel, f), "utf8") }));
  dir("loops/docs", ".md");
  dir("docs", ".md");
  for (const f of ["AGENTS.md", "README.md"])
    out.push({ name: f, text: readFileSync(join(ROOT, f), "utf8") });
  dir("loops/prompts", ".md");
  dir("loops/roles/words", ".md");
  // One source per builder: its cases ("skepticBrief code 1", ...) repeat the builder's text by design.
  const builders = new Map();
  for (const [name, text] of Object.entries(briefRenders())) {
    const builder = name.split(" ")[0];
    builders.set(builder, `${builders.get(builder) ?? ""}\n\n${text}`);
  }
  for (const [builder, text] of builders) out.push({ name: `brief:${builder}`, text });
  return out;
}

describe("the repo's rules", () => {
  it("states no rule twice beyond the baseline, and the baseline has no stale entry", () => {
    const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
    const { added, stale } = compare(findDuplicates(repoSources()), baseline);
    expect(
      added,
      "a new duplicate rule: state it once (or, if it must stay, add it to the baseline)",
    ).toEqual([]);
    expect(stale, "a baseline entry no longer found: delete it from duplicate-rules-baseline.json").toEqual(
      [],
    );
  });
});
