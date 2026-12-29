// A role's or a skill's doc (door.ts), from Risa's own Markdown and the additions the config names.
//
// Each role (loop, orchestrator, planner, …) has one generic doc, the core's, in
// loops/docs/<role>.md. A project changes it through its config's
// roles group: `roles.<role>.additions` (a file merged into the generic doc) or
// `roles.<role>.replacement` (a file printed instead of it; refused for an
// append-only role, APPEND_ONLY_ROLES). An additions section
// whose ## heading is one of the generic doc's ## headings goes at the end of that
// section; the rest follow the generic doc's last line (shared/headings.ts's mergeAdditions). One
// that opens with an HTML comment (`<!-- … -->`, a pointer for someone reading the
// file itself) has it left out, and so does a one-line paragraph under its # title
// that sends the reader to the doc command for the role (dropPointer). With a section, only that heading's text: the
// heading line through the line before the next heading of its level or higher,
// from the merged doc. The tool's own commands are `{{prd}}` and `{{backlog}}` in the
// generic docs, filled from the config's tool names (the additions may use them too),
// and `{{hotfix}}` is the hotfix branch prefix (branches.prefixes.hotfix, default hotfix/).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeAdditions, partsOf, sectionOf, withoutSections } from "../shared/headings.ts";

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

/**
 * The skills (RISA-4683): Risa's steps for one moment of the work, in loops/plugin, a plugin
 * folder a session that takes skills is given, which opens one as `risa:<name>`. Their
 * files are the one copy of that text. A skill's last line runs `doc <name> --extras` as it opens,
 * for the project's added steps (roles.<name>.additions); it ends in `|| true`, since a skill
 * whose command fails is dropped whole. A session with no skills reads the same text,
 * its additions after it, with `doc <name>`.
 */
export const SKILLS = [
  ...["landing", "check", "handoff", "asking", "filing", "sessions", "release", "helpers"],
  // RISA-5736: what the prompts used to say of one moment.
  ...["wave", "takeover", "waits", "lanes", "desk", "planning"],
];

/**
 * The roles a project only appends to: a `replacement` for one is refused, never
 * read (RISA-2117, the user: "no override, just append"). A skill is one: a project adds
 * steps to it and never drops or rewords a shared one.
 */
export const APPEND_ONLY_ROLES = ["slice-rules", ...SKILLS];

/** What a skill says where the project adds no steps. */
export const NO_EXTRAS = "This project adds none.\n";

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

/** The sections of a role's generic doc its session reads as it starts (RISA-5736); the rest, at their step. */
const START_SECTIONS: Record<string, readonly string[]> = {
  planner: ["From idea to plan", "What to ask"],
};

/**
 * What ROLE's session reads of its doc as it starts: its start sections, merged, then all else the
 * project's additions say, so none of its own rules waits for a step. The whole doc for a role the
 * project replaced, and where the generic one lacks a start section.
 */
export function startDoc(
  role: string,
  { config, root, genericDir = GENERIC_DIR }: { config: DocConfig; root: string; genericDir?: string },
): string {
  const names = Object.hasOwn(START_SECTIONS, role) ? START_SECTIONS[role] : undefined;
  if (!names)
    throw new DocError(`--start is for ${Object.keys(START_SECTIONS).join(", ")}, not the ${role} role`);
  const whole = roleDoc(role, { config, root, genericDir });
  const entry = config.roles?.[role] ?? {};
  if (entry.replacement) return whole;
  const generic = read(join(genericDir, `${role}.md`), `the ${role} role's generic doc`);
  if (!names.every((name) => partsOf(generic).some((p) => p.heading === name))) return whole;
  const sections = names.map((name) => sectionOf(whole, name) ?? "");
  const file = entry.additions;
  const own = file
    ? withoutSections(
        fillNames(
          dropPointer(
            read(join(root, file), `the ${role} role's additions, ${file},`).replace(LEADING_COMMENT, ""),
            role,
          ),
          config,
        ),
        names,
      )
    : "";
  return [...sections, own]
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n")
    .concat("\n");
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

/**
 * What is wrong with a project's own role docs, one line each, named from ROOT: an entry whose file
 * is missing or whose doc can't be put together, and, beside PREFERENCES (the preferences doc's
 * path, when ROOT has it), a .md no role names.
 */
export function validateDocs({
  config,
  root,
  preferences,
}: {
  config: DocConfig;
  root: string;
  preferences?: string;
}): string[] {
  const problems: string[] = [];
  const files: string[] = [];
  for (const [role, entry] of Object.entries(config.roles ?? {})) {
    const kind = entry.replacement ? "replacement" : "additions";
    const file = entry[kind];
    if (!file) continue;
    files.push(file);
    if (!existsSync(join(root, file))) {
      problems.push(`${file}: missing (roles.${role}.${kind})`);
      continue;
    }
    try {
      roleDoc(role, { config, root });
    } catch (e) {
      if (!(e instanceof DocError)) throw e;
      problems.push(`${file}: ${e.message.replaceAll(`${root}/`, "")} (roles.${role})`);
    }
  }
  if (!preferences) return problems;
  const folder = dirname(preferences);
  for (const f of readdirSync(join(root, folder)).filter((f: string) => f.endsWith(".md"))) {
    const file = folder === "." ? f : `${folder}/${f}`;
    if (file !== preferences && !files.includes(file))
      problems.push(`${file}: no role names it (roles.<role>.additions or replacement)`);
  }
  return problems;
}
