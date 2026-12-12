// The flavor line (RISA-914): the one prompt line a persona's session reads, its words
// in code-read/lines.md, and the flavor CLI. Apart from flavor.mjs, which a project's
// node_modules copy reaches (config/machine.mjs reads FLAVORS) and Node strips no types
// there: that module imports nothing .ts, so the Markdown reader (prompt-text.ts) is here.
//
// CLI (the machine's flavor, from the machine config; a config that doesn't load
// reads as the default):
//   node flavor-line.ts persona <role> <name>   `<rank>\t<name>`; nothing under none
//   node flavor-line.ts label <role> <name>     `<Rank> <Name>`; nothing under none
//   node flavor-line.ts line <role> <name>      the prompt's flavor line; nothing under none
// Each takes the session's persona (captain.mjs's machinePersona): for the backlog
// role, <name> is its drawn admiral (RISA_CAPTAIN), not a session name to hash; any
// other role's steps past the names other live sessions on the machine wear.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_FLAVOR, ROLES, label, packOf } from "./flavor.mjs";
import type { Pack, Persona } from "./flavor.mjs";
import { codeRead, fragmentText } from "./prompt-text.ts";

/**
 * The one prompt line for ROLE's PERSONA: who the session is, the light touch in
 * replies only, the pack's log its narration of its own work reads as (none without
 * one), the user's title only when speaking to them, and where the flavor never goes;
 * "" for no persona or a role the pack doesn't name.
 */
export const flavorLine = (role: string, persona: Persona | null | undefined, flavor = DEFAULT_FLAVOR) =>
  packLine(packOf(flavor), role, persona);

/** flavorLine's line under PACK itself (tests pass a pack the table doesn't hold). */
export function packLine(pack: Pack, role: string, persona: Persona | null | undefined) {
  if (!persona || !Object.hasOwn(pack.roles, role)) return "";
  return fragmentText("persona", codeRead("lines"), {
    values: new Map([
      ["who", label(persona)],
      ["log", pack.log ?? ""],
      ["address", pack.address],
    ]),
    on: new Set(pack.log ? ["log"] : []),
  });
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const [verb, role, name] = process.argv.slice(2);
  if (!["persona", "label", "line"].includes(verb ?? "") || !ROLES.includes(role ?? "") || !name) {
    console.error(`usage: flavor-line.ts persona|label|line <role> <name>   (role: ${ROLES.join(", ")})`);
    process.exit(2);
  }
  // Loaded here, not at the top, and without a top-level await: machine.mjs (which
  // captain.mjs loads) asks flavor.mjs for FLAVORS, and an await here would hold
  // its import forever. machineFlavor: a config that doesn't load reads as the default.
  import("../sessions/captain.mjs").then(({ machineFlavor, machinePersona }) => {
    const flavor = machineFlavor();
    const persona = machinePersona(role as string, name, flavor);
    const out =
      verb === "persona"
        ? persona && `${persona.rank}\t${persona.name}`
        : verb === "label"
          ? label(persona)
          : flavorLine(role as string, persona, flavor);
    if (out) console.log(out);
  });
}
