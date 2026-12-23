// prompt-text.ts, the words of a prompt (RISA-2659): the marks and their faults on made-up
// templates, and the real prompt files' names against the modules that switch them.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fragmentText, marksOf, promptText, wordsAt } from "./prompt-text.ts";

const SHARED = `# Rules

Not printed.

{{fragment oven}}
- Check the {{part}} oven{{#night}} twice{{/night}}.
{{/fragment}}
`;

/**
 * TEXT filled as made.md.
 * @param {string} text @param {Record<string, string>} [values] @param {string[]} [on] @param {string} [shared]
 */
const fill = (text, values = {}, on = [], shared = SHARED) =>
  promptText(
    { file: "made.md", text },
    { file: "shared.md", text: shared },
    { values: new Map(Object.entries(values)), on: new Set(on) },
  );

describe("wordsAt", () => {
  it("loads a file by its URL or path, and a missing one fails naming its path from the root", () => {
    const words = new URL("../sessions/words.md", import.meta.url);
    expect(marksOf(wordsAt(words)).map((m) => m.name)).toContain("headless");
    expect(wordsAt(fileURLToPath(words))).toEqual(wordsAt(words));
    expect(() => wordsAt(new URL("../sessions/no-such.md", import.meta.url))).toThrow(
      "loops/sessions/no-such.md: can't be read",
    );
  });
});

describe("the marks", () => {
  it("prints a section on and its opposite off, inside a sentence and on lines of their own", () => {
    const inline = "Bake{{#night}} at night{{/night}}{{^night}} by day{{/night}}.\n";
    expect(fill(inline, {}, ["night"])).toBe("Bake at night.\n");
    expect(fill(inline)).toBe("Bake by day.\n");
    const lines = "One\n{{#night}}\nTwo\n{{/night}}\n  {{^night}}\nThree\n{{/night}}  \nFour\n";
    expect(fill(lines, {}, ["night"])).toBe("One\nTwo\nFour\n");
    expect(fill(lines)).toBe("One\nThree\nFour\n");
    // The last line of a file that ends without a newline.
    expect(fill("{{#night}}\nTwo\n{{/night}}", {}, ["night"])).toBe("Two\n");
  });

  it("nests sections: an inner one on prints nothing in an outer one that is off", () => {
    const text = "{{#a}}\nA\n{{#b-two}}\nB\n{{/b-two}}\n{{^b-two}}\nC\n{{/b-two}}\n{{/a}}\nEnd\n";
    expect(fill(text, {}, ["a", "b-two"])).toBe("A\nB\nEnd\n");
    expect(fill(text, {}, ["a"])).toBe("A\nC\nEnd\n");
    expect(fill(text, {}, ["b-two"])).toBe("End\n");
  });

  it("prints a shared rule with the prompt's values and sections, without its last newline", () => {
    expect(fill("{{> oven}}\nNext\n", { part: "big" }, ["night"])).toBe(
      "- Check the big oven twice.\nNext\n",
    );
    expect(fill("{{> oven}} Then rest.\n", { part: "big" })).toBe("- Check the big oven. Then rest.\n");
  });

  it("puts a value in as it is, never read for marks", () => {
    const order = 'a=b {{x}} {{#late}} $HOME $& $1 `\\\\`\n\n  "it\'s" é';
    expect(fill("{{order}}|{{^late}}on time{{/late}}\n", { order })).toBe(`${order}|on time\n`);
  });

  it("needs no value in a section that is off", () => {
    expect(fill("{{#night}}{{lamp}}{{/night}}Done\n")).toBe("Done\n");
  });
});

describe("the faults", () => {
  it.each([
    ["{{/night}}\n", SHARED, /^made\.md:1: \{\{\/night\}\} closes nothing/],
    ["One\n{{Night}}\n", SHARED, /^made\.md:2: \{\{Night\}\} is no mark/],
    ["One {{night\n}}\n", SHARED, /^made\.md:1: \{\{ is never closed/],
    ["{{fragment oven}}x{{/fragment}}", SHARED, /^made\.md:1: \{\{fragment oven\}\} starts outside/],
    ["x", `${SHARED}${SHARED}`, /^shared\.md:\d+: \{\{fragment oven\}\} is there twice/],
    ["Fine.\n{{lamp}}\n", SHARED, /^made\.md:2: \{\{lamp\}\} has no value/],
    ["{{#night}}\nTwo\n", SHARED, /^made\.md:1: \{\{#night\}\} is never closed/],
    ["{{#night}}\n{{/day}}\n", SHARED, /^made\.md:2: \{\{#night\}\} \(line 1\) is closed by \{\{\/day\}\}/],
    ["{{#night}}{{> cake}}{{/night}}", SHARED, /^made\.md:1: no shared rule is called cake/],
  ])("%j", (text, shared, error) => {
    expect(() => fill(text, {}, [], shared)).toThrow(error);
  });

  it("names every rule of a longer ring", () => {
    const ring = "{{fragment a}}{{> b}}{{/fragment}}{{fragment b}}{{> a}}{{/fragment}}";
    const filling = { values: new Map(), on: new Set() };
    expect(() => fragmentText("a", { file: "shared.md", text: ring }, filling)).toThrow(
      "shared.md:1: the shared rule a includes itself (a > b > a)",
    );
  });
});

describe("the real prompts", () => {
  const dir = join(import.meta.dirname, "..");
  const read = (/** @type {string} */ path) => readFileSync(join(dir, path), "utf8");
  const files = ["roles/words", "roles/kinds"].flatMap((d) =>
    readdirSync(join(dir, d)).map((f) => `${d}/${f}`),
  );
  const marks = files
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) => marksOf({ file: f, text: read(f) }).map((m) => ({ ...m, file: f })));

  it("every section is switched by its literal name in a module", () => {
    // The kinds' modules switch theirs through a Composer, or name them in a row's list.
    const modules = [...files.filter((f) => f.endsWith(".ts")), "roles/compose.ts"].map(read).join("\n");
    const switched = new Set([...modules.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]));
    expect(switched).toContain("bye");
    const unswitched = marks.filter((m) => /section|opposite/.test(m.kind) && !switched.has(m.name));
    expect(unswitched.map((m) => `${m.file}:${m.line} ${m.name}`)).toEqual([]);
  });

  it("every shared rule asked for is a fragment of shared.md", () => {
    const rules = new Set(marks.filter((m) => m.kind === "fragment").map((m) => m.name));
    const asked = marks.filter((m) => m.kind === "rule");
    expect(asked.length).toBeGreaterThan(0);
    const unknown = asked.filter((m) => !rules.has(m.name));
    expect(unknown.map((m) => `${m.file}:${m.line} ${m.name}`)).toEqual([]);
  });
});
