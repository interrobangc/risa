// The two doors planning loads on a call, never as it loads: prompts, hooks and jobs load
// planning's door where no backlog/ lies beside loops/, and most ask nothing of agent roles, whose
// modules would add to every one of those starts.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const backlogDoor = (): typeof import("../../backlog/door.ts") => require("../../backlog/door.ts");
export const rolesDoor = (): typeof import("../roles/door.ts") => require("../roles/door.ts");
