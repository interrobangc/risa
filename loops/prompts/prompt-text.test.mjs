// prompt-text.ts, the words of a prompt (RISA-2659): the marks and their faults on made-up
// templates, the bash side (shared.sh's fill, switch, print_prompt, fragment) in a throwaway
// repo, and the real prompt files' names against the scripts that switch them.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeRepo } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { fragmentText, marksOf, promptText } from "./prompt-text.ts";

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

  it("needs no value in a section that is off", () => {
    expect(fill("{{#night}}{{lamp}}{{/night}}Done\n")).toBe("Done\n");
  });
});

describe("the faults a script never sees apart (the five it does are below)", () => {
  it.each([
    ["{{/night}}\n", SHARED, /^made\.md:1: \{\{\/night\}\} closes nothing/],
    ["One\n{{Night}}\n", SHARED, /^made\.md:2: \{\{Night\}\} is no mark/],
    ["One {{night\n}}\n", SHARED, /^made\.md:1: \{\{ is never closed/],
    ["{{fragment oven}}x{{/fragment}}", SHARED, /^made\.md:1: \{\{fragment oven\}\} starts outside/],
    ["x", `${SHARED}${SHARED}`, /^shared\.md:\d+: \{\{fragment oven\}\} is there twice/],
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

describe("from a prompt's script", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let prompts;
  beforeAll(() => {
    root = tempDir("prompt-text-");
    makeRepo(root);
    prompts = join(root, "loops/prompts");
  });
  afterAll(() => removeTemp(root));

  /** SCRIPT run after shared.sh, as prompt.sh runs a kind's part. @param {string} script */
  const bash = (script) => {
    const start = `set -euo pipefail; source "${root}/loops/shared/lib.sh"; source "${prompts}/shared.sh"\n`;
    const r = runGroup("bash", ["-c", start + script], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: "", RISA_MACHINE_CONFIG: "" },
    });
    return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
  };

  it("puts a value in as it is, the later of one name, and a row's values in its own rule", () => {
    writeFileSync(
      join(prompts, "made.md"),
      "{{prd}}: {{order}}|{{^late}}on time{{/late}}{{#late}}late{{/late}}\n{{rows}}\n",
    );
    writeFileSync(
      join(prompts, "shared.md"),
      `${readFileSync(join(prompts, "shared.md"), "utf8")}\n{{fragment loaf}}\n- {{loaf}}{{#late}} (late){{/late}}\n{{/fragment}}\n`,
    );
    const order = 'a=b {{x}} {{#late}} $HOME $& $1 `\\`\n\n  "it\'s" é';
    writeFileSync(join(root, "order"), order);
    const r = bash(
      'fill order first; fill order "$(cat order)"; rows=$(for l in rye oat; do fill loaf "$l"; fragment loaf; done)\n' +
        'fill rows "$rows"; switch late; print_prompt made',
    );
    expect(r).toEqual({ code: 0, err: "", out: `risa: ${order}|late\n- rye\n- oat\n` });
  });

  // Each: a template, the shared rules added, and the fault's line.
  it.each([
    ["a value not given", "Fine.\n{{lamp}}\n", "", "made.md:2: {{lamp}} has no value"],
    ["a section never closed", "Fine.\n{{#night}}\nTwo\n", "", "made.md:2: {{#night}} is never closed"],
    [
      "one closed by another name",
      "{{#night}}x{{/day}}\n",
      "",
      "made.md:1: {{#night}} (line 1) is closed by {{/day}}",
    ],
    ["an unknown shared rule", "Fine.\n{{> cake}}\n", "", "made.md:2: no shared rule is called cake"],
    [
      "a rule that includes itself",
      "{{> egg}}\n",
      "{{fragment egg}}{{> egg}}{{/fragment}}",
      "shared.md:1: the shared rule egg includes itself (egg > egg)",
    ],
  ])("%s: exit 1, the file and the name on stderr, nothing on stdout", (_, text, shared, fault) => {
    const real = readFileSync(join(prompts, "shared.md"), "utf8");
    writeFileSync(join(prompts, "made.md"), text);
    writeFileSync(join(prompts, "shared.md"), `${shared}${real}`);
    try {
      expect(bash("print_prompt made; echo went on")).toEqual({
        code: 1,
        out: "",
        err: `prompt: loops/prompts/${fault}\n`,
      });
    } finally {
      writeFileSync(join(prompts, "shared.md"), real);
    }
  });
});

describe("a faulty shared rule makes prompt.sh print nothing and exit 1, though bash drops a $(…)'s exit code", () => {
  /** @type {string} */ let root;
  beforeAll(() => {
    root = tempDir("prompt-fault-");
    makeRepo(root);
  });
  afterAll(() => removeTemp(root));

  /** SCRIPT in a kind's place, run by the real prompt.sh with its exit trap. */
  const run = (/** @type {string} */ script) => {
    writeFileSync(join(root, "loops/prompts/tidy.sh"), script);
    const r = runGroup("bash", [join(root, "loops/prompt.sh"), "tidy"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: "", RISA_MACHINE_CONFIG: "" },
    });
    return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
  };

  it.each([
    ["in a heredoc", "cat <<END\n$(fragment cake)\nEND\nexit 0\n"],
    [
      "in a row loop whose later row succeeds",
      'rows=$(for r in cake temp-files; do fragment $r || true; done)\necho "$rows"\nexit 0\n',
    ],
    ["in a fill", 'fill rows "$(fragment cake)"\nexit 0\n'],
    // RISA-3563: the fault's byte has nowhere to go. No file can grow (as on a full disk), or
    // descriptor 5 is closed.
    [
      "with no room for a file to grow",
      'echo a\ntrap "" XFSZ\nulimit -f 0\nfill rows "$(fragment cake)"\nexit 0\n',
    ],
    ["with descriptor 5 closed", 'echo a\nexec 5>&-\nfill rows "$(fragment cake)"\nexit 0\n'],
    // The exit path prints rules of its own (the live waits), after the prompt's exit 0.
    ["on the exit path", 'watch_session=s\nwatches_line() { echo "$(fragment cake)"; }\nexit 0\n'],
  ])("%s", (_, script) => {
    expect(run(script)).toEqual({
      code: 1,
      out: "",
      err: "prompt: loops/prompts/shared.md:1: no shared rule is called cake\n",
    });
  });

  // RISA-3563: the first 1024 bytes fit, and the write that stops there gives no error of its own.
  it("a text whose write is cut short", () => {
    const script = `trap "" XFSZ\nulimit -f 1\nfill agents_doc ${"a".repeat(3000)}\nfragment in-context\nexit 0\n`;
    expect(run(script)).toEqual({
      code: 1,
      out: "",
      err: expect.stringMatching(/^prompt: the text can't be written \(EFBIG.*\)\n$/),
    });
  });
});

describe("the rules shared.sh holds under a name, from one call", () => {
  /** @type {string} */ let root;
  beforeAll(() => {
    root = tempDir("prompt-sourced-");
    makeRepo(root);
  });
  afterAll(() => removeTemp(root));

  it("each gets its own rule; a fault in one prints nothing, names it and exits 1", () => {
    const names = {
      prefs_read: "prefs-read",
      default_rule: "default",
      skeptic_rule: "skeptic",
      no_enter_worktree: "worktree",
      sendmessage_fallback: "message-fallback",
      mail_line: "mail",
      tmp_rule: "temp-files",
      override_rule: "override",
      ask_format_rule: "ask-format",
      prefs_line: "prefs-line",
    };
    const shared = join(root, "loops/prompts/shared.md");
    // Each rule's words are its own name, one rule a line.
    const rules = Object.values(names)
      .map((n) => `{{fragment ${n}}}${n}{{/fragment}}\n`)
      .join("");
    writeFileSync(shared, rules);
    const print = Object.keys(names).map((v) => `printf '%s|' "$${v}"`);
    writeFileSync(join(root, "loops/prompts/tidy.sh"), `${print.join("\n")}\nexit 0\n`);
    const run = () => {
      const r = runGroup("bash", [join(root, "loops/prompt.sh"), "tidy"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: "", RISA_MACHINE_CONFIG: "" },
      });
      return { code: r.status, out: String(r.stdout), err: String(r.stderr) };
    };
    const expected = Object.values(names).map((n) => (n === "prefs-line" ? `\n${n}` : n));
    expect(run()).toEqual({ code: 0, err: "", out: `${expected.join("|")}|` });
    writeFileSync(shared, rules.replace("}}override{{", "}}{{> cake}}{{"));
    expect(run()).toEqual({
      code: 1,
      out: "",
      err: "prompt: loops/prompts/shared.md:8: no shared rule is called cake\n",
    });
  });
});

describe("the real prompts", () => {
  const dir = import.meta.dirname;
  const read = (/** @type {string} */ path) => readFileSync(join(dir, path), "utf8");
  const files = readdirSync(dir);
  const marks = files
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) => marksOf({ file: f, text: read(f) }).map((m) => ({ ...m, file: f })));

  it("every section is switched by its literal name in a script", () => {
    const scripts = [...files.filter((f) => f.endsWith(".sh")), "../prompt.sh"]
      .map((f) => read(f).replace(/^\s*#.*$/gm, ""))
      .join("\n");
    const switched = new Set(
      [
        ...scripts.matchAll(
          /(?:^|[;&|{(!)]|\b(?:then|else|do))[ \t]*(?:section|switch) ([a-z0-9-]+)(?=[\s;)}]|$)/gm,
        ),
      ].map((m) => m[1]),
    );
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
