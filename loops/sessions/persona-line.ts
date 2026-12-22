// The persona's line of a prompt, as a process (RISA-914): `loops/prompt.sh` runs it until the
// prompts are composed in TypeScript (RISA-4803). The words and the packs are agent roles'; who the
// session is comes from the machine's flavor and the names other live sessions wear (captain.ts's
// machinePersona).
//
//   node persona-line.ts <role> <name>   the line; nothing under `none`, or for a role with no persona
//
// For the backlog role, <name> is its drawn admiral (RISA_CAPTAIN), not a session name to hash.
import { flavorLine } from "../roles/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { machineFlavor, machinePersona } from "./captain.ts";

if (isMain(import.meta.url)) {
  const [role, name] = process.argv.slice(2);
  if (!role || !name) {
    console.error("usage: persona-line.ts <role> <name>");
    process.exit(2);
  }
  const flavor = machineFlavor();
  const line = flavorLine(role, machinePersona(role, name, flavor), flavor);
  if (line) console.log(line);
}
