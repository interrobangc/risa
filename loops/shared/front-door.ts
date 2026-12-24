// Where a release's front door is, for whoever starts a command of it.
import { join } from "node:path";

/** The front door's command: the program and its file, from the release at ROOT. */
export function frontDoor(root: string): string[] {
  return ["node", join(root, "loops/commands/cli.ts")];
}
