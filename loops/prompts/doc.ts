#!/usr/bin/env node
// doc <role> [section]: a role's doc as a session reads it.
//
// Each role (loop, orchestrator, planner, …) has one generic doc, the core's, in
// docs/<role>.md beside this file. A project changes it through its config's
// roles group: `roles.<role>.additions` (a file merged into the generic doc) or
// `roles.<role>.replacement` (a file printed instead of it; refused for an
// append-only role, APPEND_ONLY_ROLES). An additions section
// whose ## heading is one of the generic doc's ## headings goes at the end of that
// section; the rest follow the generic doc's last line (mergeAdditions). One
// that opens with an HTML comment (`<!-- … -->`, a pointer for someone reading the
// file itself) has it left out, and so does a one-line paragraph under its # title
// that sends the reader to this command for the role (dropPointer). With a section, only that heading's text: the
// heading line through the line before the next heading of its level or higher,
// from the merged doc. The tool's own commands are `{{prd}}` and `{{backlog}}` in the
// generic docs, filled from the config's tool names (the additions may use them too),
// and `{{hotfix}}` is the hotfix branch prefix (branches.prefixes.hotfix, default hotfix/).
//
// `--additions-section <role> <heading>` prints that section of the role's additions
// file alone (exit 1 when it has none): how a prompt tells a project replaces a part.
// Exit 2 on an unknown role or section, a named file that is missing, or a role
// that names both. Every prompt and core file names a role's doc through this
// command, never by its path.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { ConfigError, loadConfig, toolCommands } from "../config/config.ts";

/** The core's generic role docs. */
export const GENERIC_DIR = fileURLToPath(new URL("../docs", import.meta.url));
/** The skills' folder: <name>/SKILL.md each. */
export const SKILLS_DIR = fileURLToPath(new URL("../plugin/skills", import.meta.url));

export class DocError extends Error {}

/** What the doc command reads of a config. */
type DocConfig = {
  roles?: Record<string, { additions?: string; replacement?: string }>;
  branches?: { prefixes?: { hotfix?: string } };
  tool?: { prd?: string; backlog?: string };
};
type Heading = { level: number; text: string };
type Part = { heading?: string; lines: string[] };

/**
 * The skills (RISA-4683): Risa's steps for one moment of the work, in loops/plugin, a Claude Code
 * plugin folder session.sh gives every Claude session, which opens one as `risa:<name>`. Their
 * files are the one copy of that text. A skill's last line runs `doc <name> --extras` as it opens,
 * for the project's added steps (roles.<name>.additions); it ends in `|| true`, since claude drops
 * a whole skill whose command fails. A session with no skills (a Codex one) reads the same text,
 * its additions after it, with `doc <name>`.
 */
export const SKILLS = ["landing", "check", "handoff", "asking", "filing", "sessions", "release"];

/**
 * The roles a project only appends to: a `replacement` for one is refused, never
 * read (RISA-2117, the user: "no override, just append"). A skill is one: a project adds
 * steps to it and never drops or rewords a shared one.
 */
export const APPEND_ONLY_ROLES = ["slice-rules", ...SKILLS];

/** What a skill says where the project adds no steps. */
const NO_EXTRAS = "This project adds none.\n";

/** An additions file's opening HTML comment, with the blank lines after it. */
const LEADING_COMMENT = /^<!--[\s\S]*?-->[ \t]*\n(\s*\n)*/;

/**
 * An additions file's opening pointer, for someone reading the file itself: under
 * its # title, a one-line paragraph sending them to the doc command (`Read after
 * the generic planner doc (\`risa doc planner\`).`). The merged doc already is
 * what it points to, so it is left out; the title stays.
 */
export const dropPointer = (additions: string, role: string) =>
  additions.replace(
    /^(# [^\n]*\n\s*\n)[^\n#][^\n]*`[^`\n]*\bdoc ([\w-]+)`[^\n]*(?:\n(?:[ \t]*\n)+|\n?$)/,
    (m, title, named) => (named === role ? title : m),
  );

const read = (file: string, what: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") throw new DocError(`${what} is missing (${file})`);
    throw e;
  }
};

/**
 * The roles there are: the config's, and the core's generic docs.
 */
export function knownRoles(config: DocConfig, genericDir = GENERIC_DIR) {
  let generic: string[] = [];
  try {
    generic = readdirSync(genericDir)
      .filter((f: string) => f.endsWith(".md"))
      .map((f: string) => f.slice(0, -3));
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT") throw e;
  }
  return [...new Set([...Object.keys(config.roles ?? {}), ...generic, ...SKILLS])].sort();
}

/**
 * Each line's ATX heading (level and text), or undefined for a line that is none:
 * fenced lines never are. A fence closes only on its own marker (the same
 * character, at least as long, nothing after it); a heading's closing #s don't count.
 */
export function headingsOf(lines: string[]): (Heading | undefined)[] {
  /** The open fence's marker. */
  let fence: string | undefined;
  return lines.map((l) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = undefined;
      return undefined;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (open) {
      fence = open[1];
      return undefined;
    }
    const m = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(l);
    if (!m) return undefined;
    const text = (m[2] ?? "").replace(/(^|\s+)#+$/, "").trim();
    return { level: m[1].length, text };
  });
}

/**
 * A doc cut at its # and ## headings: the part before the first, then one part
 * per heading, each with its ## heading's text (none for a # part or the first).
 */
const partsOf = (markdown: string) => {
  const lines = markdown.split("\n");
  const heads = headingsOf(lines);
  const parts: Part[] = [{ lines: [] }];
  lines.forEach((l, i) => {
    const h = heads[i];
    if (h && h.level <= 2) parts.push({ heading: h.level === 2 ? h.text : undefined, lines: [] });
    parts[parts.length - 1].lines.push(l);
  });
  return parts;
};

/**
 * The generic doc with the additions merged in: an additions ## section whose
 * heading is one of the generic doc's ## headings has its body put at the end of
 * that section; the rest (the part before any heading, the sections matching
 * none) follow the generic doc's last line, in their order.
 */
export function mergeAdditions(generic: string, additions: string) {
  const target = partsOf(generic);
  const byHeading = new Map();
  for (const p of target)
    if (p.heading !== undefined && !byHeading.has(p.heading)) byHeading.set(p.heading, p);
  const rest: string[][] = [];
  let merged = false;
  for (const part of partsOf(additions)) {
    const into = part.heading === undefined ? undefined : byHeading.get(part.heading);
    if (!into) {
      rest.push(part.lines);
      continue;
    }
    merged = true;
    const body = part.lines
      .slice(1)
      .join("\n")
      .replace(/^\s*\n/, "")
      .replace(/\s*$/, "");
    if (!body) continue;
    const text = into.lines.join("\n");
    const end = text.replace(/\n*$/, "");
    into.lines = `${end}\n\n${body}${text.slice(end.length)}`.split("\n");
  }
  const out = target
    .map((p) => p.lines)
    .flat()
    .join("\n");
  if (!merged) return `${generic.replace(/\n*$/, "\n")}\n${additions}`;
  const left = rest
    .flat()
    .join("\n")
    .replace(/^\s*\n/, "");
  return left.trim() ? `${out.replace(/\n*$/, "\n")}\n${left.replace(/\n*$/, "\n")}` : out;
}

/**
 * The heading's text in a Markdown doc (ATX headings outside code fences), or
 * undefined when it has none. A fence closes only on its own marker (the same
 * character, at least as long, nothing after it); a heading's closing #s don't
 * count. The first heading with the text wins, at any level, and its section
 * runs to the next heading at that level or above.
 * `heading` is the heading's text, without its #s.
 */
export function sectionOf(markdown: string, heading: string) {
  const lines = markdown.split("\n");
  const heads = headingsOf(lines);
  const start = heads.findIndex((h) => h?.text === heading.trim());
  if (start < 0) return undefined;
  const level = heads[start]!.level;
  const end = heads.findIndex((h, i) => i > start && h !== undefined && h.level <= level);
  return lines
    .slice(start, end < 0 ? undefined : end)
    .join("\n")
    .replace(/\n*$/, "\n");
}

/**
 * The generic docs' placeholders: the tool's own commands, `{{prd}}` and `{{backlog}}`,
 * and the hotfix branch prefix, `{{hotfix}}` (RISA-1727).
 */
export const NAME_PLACEHOLDER = /\{\{(prd|backlog|hotfix)\}\}/g;

/**
 * A doc with the config's command names (tool.prd, tool.backlog) in place of its placeholders,
 * and its hotfix branch prefix (branches.prefixes.hotfix, default `hotfix/`); a config without
 * the command names leaves those placeholders.
 */
export const fillNames = (text: string, config: DocConfig) =>
  text.replace(NAME_PLACEHOLDER, (m, name: "prd" | "backlog" | "hotfix") =>
    name === "hotfix" ? (config.branches?.prefixes?.hotfix ?? "hotfix/") : (config.tool?.[name] ?? m),
  );

/** A project's added steps for a skill, as its extras command prints them; "" when it has none. */
export function skillExtras(role: string, { config, root }: { config: DocConfig; root: string }): string {
  if (!SKILLS.includes(role)) throw new DocError(`${role} is no skill (${SKILLS.join(", ")})`);
  const entry = config.roles?.[role] ?? {};
  if (entry.replacement) throw new DocError(appendOnly(role, entry.replacement));
  if (!entry.additions) return "";
  const text = read(join(root, entry.additions), `the ${role} role's additions, ${entry.additions},`);
  return fillNames(dropPointer(text.replace(LEADING_COMMENT, ""), role), config);
}

/** A skill's own steps: its SKILL.md without the frontmatter and the line that runs the extras command. */
const skillSteps = (role: string): string =>
  read(join(SKILLS_DIR, role, "SKILL.md"), `the ${role} skill`)
    .replace(/^---\n[\s\S]*?\n---\n\s*/, "")
    .replace(/^!`[^`\n]*`\n?/m, "");

/** Why an append-only role's REPLACEMENT is refused. */
const appendOnly = (role: string, replacement: string): string =>
  `the ${role} role takes additions only (roles.${role}.additions), never a replacement (${replacement})`;

/**
 * A role's doc: the generic one, then the additions; or the replacement alone. A skill's: its
 * steps, then the project's.
 */
export function roleDoc(
  role: string,
  {
    config,
    root,
    section,
    genericDir = GENERIC_DIR,
  }: { config: DocConfig; root: string; section?: string; genericDir?: string },
) {
  const entry = config.roles?.[role] ?? {};
  if (entry.replacement && entry.additions)
    throw new DocError(`the ${role} role names both a replacement and additions; keep one`);
  if (entry.replacement && APPEND_ONLY_ROLES.includes(role))
    throw new DocError(appendOnly(role, entry.replacement));
  const roles = knownRoles(config, genericDir);
  if (!roles.includes(role))
    throw new DocError(`no role "${role}" (the roles: ${roles.join(", ") || "none"})`);
  let text: string;
  if (SKILLS.includes(role)) {
    text = skillSteps(role) + (skillExtras(role, { config, root }) || NO_EXTRAS);
  } else if (entry.replacement) {
    text = read(join(root, entry.replacement), `the ${role} role's replacement, ${entry.replacement},`);
  } else {
    text = read(join(genericDir, `${role}.md`), `the ${role} role's generic doc`);
    if (entry.additions) {
      const additions = read(
        join(root, entry.additions),
        `the ${role} role's additions, ${entry.additions},`,
      );
      text = mergeAdditions(text, dropPointer(additions.replace(LEADING_COMMENT, ""), role));
    }
  }
  text = fillNames(text, config);
  if (!section) return text;
  const part = sectionOf(text, section);
  if (part === undefined) throw new DocError(`the ${role} doc has no section "${section}"`);
  return part;
}

/**
 * One ## section of a role's additions file alone, as roleDoc reads that file (its
 * leading comment and pointer left out), or undefined when the role has no additions
 * or they have no such section: whether a project replaces part of a generic doc, such
 * as the backlog's _Fix topics_ (RISA-1324). A named file that is missing throws.
 * `heading` is the heading's text, without its #s.
 */
export function additionsSection(
  role: string,
  heading: string,
  { config, root }: { config: DocConfig; root: string },
) {
  const file = config.roles?.[role]?.additions;
  if (!file) return undefined;
  const additions = read(join(root, file), `the ${role} role's additions, ${file},`);
  return sectionOf(dropPointer(additions.replace(LEADING_COMMENT, ""), role), heading);
}

/** The doc command, as its errors name it: the config's tool name, or the subcommand alone when the config won't load. */
const docCommand = () => {
  try {
    return `${toolCommands().prd} doc`;
  } catch {
    return "doc";
  }
};

if (isMain(import.meta.url)) {
  const [role, ...rest] = process.argv.slice(2);
  try {
    const { config, root } = loadConfig();
    // --additions-section <role> <heading>: that section of the role's additions alone,
    // exit 1 when there is none (the prompts' fix_topics_section in prompts/shared.sh).
    if (role === "--additions-section") {
      const part = additionsSection(rest[0] ?? "", rest.slice(1).join(" "), { config, root });
      if (part === undefined) process.exit(1);
      process.stdout.write(part);
      process.exit(0);
    }
    const asksHelp = role === "help" || role === "--help" || role === "-h";
    // A help flag first after the role, or last after a section, asks for the usage (RISA-2287).
    const flagsHelp = (w: string | undefined) => w === "--help" || w === "-h";
    if (!role || asksHelp || flagsHelp(rest[0]) || flagsHelp(rest.at(-1))) {
      const usage = `usage: ${toolCommands(config).prd} doc <role> [section]\n       ${toolCommands(config).prd} doc <skill> --extras   (the project's added steps alone: ${SKILLS.join(", ")})\n  the roles: ${knownRoles(config).join(", ")}\n`;
      // Asked for help: usage on stdout, exit 0. No role at all is a mistake: stderr, exit 2.
      (role ? process.stdout : process.stderr).write(usage);
      process.exit(role ? 0 : 2);
    }
    if (rest.length === 1 && rest[0] === "--extras")
      process.stdout.write(skillExtras(role, { config, root }) || NO_EXTRAS);
    else process.stdout.write(roleDoc(role, { config, root, section: rest.join(" ") || undefined }));
  } catch (e) {
    if (!(e instanceof DocError || e instanceof ConfigError)) throw e;
    process.stderr.write(
      `${docCommand()}: ${e instanceof ConfigError ? e.problems.join("; ") : e.message}\n`,
    );
    process.exit(2);
  }
}
