// The words of a prompt: one Markdown file per prompt (loops/roles/words/<kind>.md; the topic kinds'
// in loops/prompts/ until RISA-4803 moves them), the rules several prompts share in shared.md, and
// the few marks code fills in (RISA-2659). This
// header is where the marks are documented; there are five, all in double braces:
//
//   {{name}}                  a value. Lowercase words joined by `_`. It goes in as it is and
//                             is never read for marks itself: a brief may hold double braces.
//   {{#name}}…{{/name}}       a section, printed when the name is on; {{^name}}…{{/name}} is
//                             printed when it is off. Lowercase words joined by `-`. Sections
//                             nest, and work inside a sentence or round whole lines.
//   {{> name}}                the shared rule of that name, with this prompt's values and sections.
//   {{fragment name}}…{{/fragment}}   in shared.md only: where a shared rule starts and ends.
//                             What stands between two rules there is for its readers, never printed.
//                             An area's words.md holds its parts the same way: code builds its
//                             text from them, loading the file with wordsAt.
//
// A section or fragment mark alone on its line leaves no line behind. A {{> name}} alone on its
// line becomes the rule's text; the rule's last newline is not part of it.
//
// There are no loops and no expressions: a list is a one-row shared rule, filled once a row.
// What a prompt says is there; which values and sections it gets is roles/compose.ts's and its kind's
// module, or for a topic kind the bash beside it (prompts/<kind>.sh), through shared.sh's fill,
// switch, section, print_prompt and fragment:
//
//   prompt-text.ts prompt|fragment <name> [<name that is on> …]   the values on standard input,
//     NAME=VALUE each ended by a zero byte, the last of a name winning. Prints the text, or one
//     line on stderr naming the file and the name at fault, and exit 1 with nothing on stdout,
//     so no session opens on a prompt with a hole.
//
// Faults: a printed value not given (one in a section that is off needs none); a section never
// closed or closed by another name; an unknown shared rule, or one that includes itself, even in
// a section that is off; double braces that are none of the five; a text that can't be written whole.
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

/** A file's name, as an error gives it, and its text. */
export type Source = { file: string; text: string };

/** What a prompt is filled with: its values, and the names of the sections that are on. */
export type Filling = { values: ReadonlyMap<string, string>; on: ReadonlySet<string> };

type MarkKind = "value" | "section" | "opposite" | "rule" | "fragment" | "close";
export type Mark = { kind: MarkKind; name: string; line: number };
type Block = Mark & { body: Node[] };
type Node = string | Mark | Block;

export class PromptTextError extends Error {}

const VALUE = "[a-z][a-z0-9]*(?:_[a-z0-9]+)*";
const NAME = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
/** The marks, each by the pattern of what its braces hold. {{/fragment}} closes as a section named so would. */
const FORMS: [MarkKind, RegExp][] = [
  ["value", new RegExp(`^(${VALUE})$`)],
  ["section", new RegExp(`^#(${NAME})$`)],
  ["opposite", new RegExp(`^\\^(${NAME})$`)],
  ["close", new RegExp(`^/(${NAME})$`)],
  ["rule", new RegExp(`^> (${NAME})$`)],
  ["fragment", new RegExp(`^fragment (${NAME})$`)],
];

const fault = (file: string, line: number, what: string): PromptTextError =>
  new PromptTextError(`${file}:${line}: ${what}`);

/** The text and the marks of a source, in order, the line of a section or fragment mark that stands alone taken out. */
function tokens({ file, text }: Source): (string | Mark)[] {
  const out: (string | Mark)[] = [];
  let at = 0;
  for (;;) {
    const open = text.indexOf("{{", at);
    if (open < 0) break;
    const line = text.slice(0, open).split("\n").length;
    const inner = /^\{\{([^{}\n]*)\}\}/.exec(text.slice(open));
    if (!inner) throw fault(file, line, "{{ is never closed by }} on its line");
    const held = inner[1] ?? "";
    const form = FORMS.map(([kind, re]) => ({ kind, name: re.exec(held)?.[1] })).find((f) => f.name);
    if (!form?.name) throw fault(file, line, `${inner[0]} is no mark a prompt knows`);
    let start = open;
    let end = open + inner[0].length;
    if (form.kind !== "value" && form.kind !== "rule") {
      const before = /(?:^|\n)([ \t]*)$/.exec(text.slice(0, open));
      const after = /^[ \t]*(?:\n|$)/.exec(text.slice(end));
      if (before && after) {
        start -= (before[1] ?? "").length;
        end += after[0].length;
      }
    }
    if (start > at) out.push(text.slice(at, start));
    out.push({ kind: form.kind, name: form.name, line });
    at = end;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Every mark of a source, in order: what a test reads the names from. */
export const marksOf = (source: Source): Mark[] => tokens(source).filter((t) => typeof t !== "string");

/** How a mark is written, for an error. */
const written = ({ kind, name }: Mark): string =>
  kind === "fragment" ? `{{fragment ${name}}}` : `{{${kind === "opposite" ? "^" : "#"}${name}}}`;

/** A source as text, marks and blocks; FRAGMENTS: whether it is shared.md, the one file that may hold them. */
function parse(source: Source, fragments = false): Node[] {
  const { file } = source;
  const top: Node[] = [];
  const open: Block[] = [];
  for (const token of tokens(source)) {
    const into = open.at(-1)?.body ?? top;
    if (typeof token === "string" || token.kind === "value" || token.kind === "rule") into.push(token);
    else if (token.kind === "close") {
      const block = open.pop();
      if (!block) throw fault(file, token.line, `{{/${token.name}}} closes nothing`);
      if (token.name !== (block.kind === "fragment" ? "fragment" : block.name))
        throw fault(
          file,
          token.line,
          `${written(block)} (line ${block.line}) is closed by {{/${token.name}}}`,
        );
    } else {
      if (token.kind === "fragment" && (!fragments || open.length))
        throw fault(file, token.line, `${written(token)} starts outside shared.md's top level`);
      const block: Block = { ...token, body: [] };
      into.push(block);
      open.push(block);
    }
  }
  const left = open.at(-1);
  if (left) throw fault(file, left.line, `${written(left)} is never closed`);
  return top;
}

/** The shared rules by name. */
function rulesOf(shared: Source): Map<string, Node[]> {
  const rules = new Map<string, Node[]>();
  for (const node of parse(shared, true)) {
    if (typeof node === "string" || !("body" in node) || node.kind !== "fragment") continue;
    if (rules.has(node.name)) throw fault(shared.file, node.line, `${written(node)} is there twice`);
    rules.set(node.name, node.body);
  }
  return rules;
}

/** One fill: the rules and what it is filled with, the same from the template down. */
class Fill {
  readonly shared: Source;
  readonly rules: Map<string, Node[]>;
  readonly filling: Filling;

  constructor(shared: Source, filling: Filling) {
    this.shared = shared;
    this.rules = rulesOf(shared);
    this.filling = filling;
  }

  /**
   * The text of NODES, which FILE holds. INSIDE: the rules being printed, outermost first. Not
   * PRINTED (a section that is off), the nodes are still walked, for their rules; the text is dropped.
   */
  text(nodes: Node[], file: string, inside: string[], printed: boolean): string {
    const { values, on } = this.filling;
    return nodes
      .map((node) => {
        if (typeof node === "string") return node;
        if ("body" in node) {
          const shown = on.has(node.name) === (node.kind === "section");
          const text = this.text(node.body, file, inside, printed && shown);
          return shown ? text : "";
        }
        if (node.kind === "rule") return this.rule(node.name, inside, printed, { file, line: node.line });
        const value = values.get(node.name);
        if (value === undefined && printed) throw fault(file, node.line, `{{${node.name}}} has no value`);
        return value ?? "";
      })
      .join("");
  }

  /** The shared rule NAME, without its last newline; FROM: where it is asked for. */
  rule(name: string, inside: string[], printed: boolean, from?: { file: string; line: number }): string {
    const { file, line } = from ?? { file: this.shared.file, line: 1 };
    const body = this.rules.get(name);
    if (!body) throw fault(file, line, `no shared rule is called ${name}`);
    if (inside.includes(name))
      throw fault(file, line, `the shared rule ${name} includes itself (${[...inside, name].join(" > ")})`);
    return this.text(body, this.shared.file, [...inside, name], printed).replace(/\n$/, "");
  }
}

/** TEMPLATE filled, with SHARED's rules. */
export const promptText = (template: Source, shared: Source, filling: Filling): string =>
  new Fill(shared, filling).text(parse(template), template.file, [], true);

/** One of SHARED's rules filled, without its last newline. */
export const fragmentText = (name: string, shared: Source, filling: Filling): string =>
  new Fill(shared, filling).rule(name, [], true);

/** The values standard input holds: NAME=VALUE entries, each ended by a zero byte. */
export const valuesOf = (input: string): Map<string, string> =>
  new Map(
    input
      .split("\0")
      .slice(0, -1)
      .map((entry) => {
        const eq = entry.indexOf("=");
        return [entry.slice(0, eq), entry.slice(eq + 1)];
      }),
  );

/** The package's root, which an error's file is named from. */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The words at AT, a Markdown file beside the code that reads it (`new URL("./words.md",
 * import.meta.url)`): a prompt, or the parts of a text code builds. A file that can't be read is
 * a fault naming its path.
 */
export function wordsAt(at: string | URL): Source {
  const path = typeof at === "string" ? at : fileURLToPath(at);
  const file = relative(ROOT, path);
  try {
    return { file, text: readFileSync(path, "utf8") };
  } catch (e) {
    throw new PromptTextError(`${file}: can't be read (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** loops/prompts/<name>.md: the topic kinds' prompts, until they are composed in TypeScript (RISA-4803). */
const source = (name: string): Source => wordsAt(new URL(`../prompts/${name}.md`, import.meta.url));
/** The rules every prompt shares, which agent roles has. */
const SHARED = new URL("../roles/words/shared.md", import.meta.url);

/**
 * TEXT to standard output, whole or a fault. Never process.stdout.write: into a file with no
 * room left it drops the rest and says nothing, and the prompt would end there (RISA-3563).
 */
export function printWhole(text: string): void {
  try {
    writeFileSync(1, text);
  } catch (e) {
    throw new PromptTextError(`the text can't be written (${e instanceof Error ? e.message : String(e)})`);
  }
}

function main([what, name, ...on]: string[]): void {
  if ((what !== "prompt" && what !== "fragment") || !name)
    throw new PromptTextError("usage: prompt-text.ts prompt|fragment <name> [<name that is on> …]");
  const filling = { values: valuesOf(readFileSync(0, "utf8")), on: new Set(on) };
  const shared = wordsAt(SHARED);
  printWhole(
    what === "prompt"
      ? promptText(source(name), shared, filling)
      : `${fragmentText(name, shared, filling)}\n`,
  );
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof PromptTextError)) throw e;
    process.stderr.write(`prompt: ${e.message}\n`);
    process.exitCode = 1;
  }
}
