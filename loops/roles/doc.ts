#!/usr/bin/env node
// doc <role> [section]: a role's doc as a session reads it (docs.ts), on the configured project.
// doc planner --start: what of it that session reads as it starts.
//
// Exit 2 on an unknown role or section, a named file that is missing, or a role
// that names both. Every prompt and core file names a role's doc through this
// command, never by its path.
import { ConfigError, loadConfig, toolCommands } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { DocError, NO_EXTRAS, SKILLS, knownRoles, roleDoc, skillExtras, startDoc } from "./docs.ts";

/** The doc command, as its errors name it: the config's tool name, or the subcommand alone when the config won't load. */
const docCommand = () => {
  try {
    return `${toolCommands().prd} doc`;
  } catch {
    // fallback: no config names the tool: the subcommand alone
    return "doc";
  }
};

if (isMain(import.meta.url)) {
  const [role, ...rest] = process.argv.slice(2);
  try {
    const { config, root } = loadConfig();
    const asksHelp = role === "help" || role === "--help" || role === "-h";
    // A help flag first after the role, or last after a section, asks for the usage (RISA-2287).
    const flagsHelp = (w: string | undefined) => w === "--help" || w === "-h";
    if (!role || asksHelp || flagsHelp(rest[0]) || flagsHelp(rest.at(-1))) {
      const usage = `usage: ${toolCommands(config).prd} doc <role> [section]\n       ${toolCommands(config).prd} doc <skill> --extras   (the project's added steps alone: ${SKILLS.join(", ")})\n       ${toolCommands(config).prd} doc planner --start   (what a planner reads as it starts)\n  the roles: ${knownRoles(config).join(", ")}\n`;
      // Asked for help: usage on stdout, exit 0. No role at all is a mistake: stderr, exit 2.
      (role ? process.stdout : process.stderr).write(usage);
      process.exit(role ? 0 : 2);
    }
    if (rest.length === 1 && rest[0] === "--extras")
      process.stdout.write(skillExtras(role, { config, root }) || NO_EXTRAS);
    else if (rest.length === 1 && rest[0] === "--start")
      process.stdout.write(startDoc(role, { config, root }));
    else process.stdout.write(roleDoc(role, { config, root, section: rest.join(" ") || undefined }));
  } catch (e) {
    if (!(e instanceof DocError || e instanceof ConfigError)) throw e;
    process.stderr.write(
      `${docCommand()}: ${e instanceof ConfigError ? e.problems.join("; ") : e.message}\n`,
    );
    process.exit(2);
  }
}
