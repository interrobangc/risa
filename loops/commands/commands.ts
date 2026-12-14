// commands.ts: the commands the front door (loops/commands/cli.ts) runs in its own process, the
// route table's `ts` entries (commands/routes.ts): each one's name to its function, imported
// statically, so the fixture copier follows them. A function takes the command word as
// typed, its arguments, where it runs (commands/here.ts) and the front door's start (which replaces
// the process with a program, checked first), and returns its exit code or never returns.
// Before a start it writes only by descriptor, as the front door does. loops/commands/routes.test.mjs
// holds this map and the table's ts entries to each other.
import type { Env, Here } from "./here.ts";
import { arms } from "./arms.ts";
import { checkoutArms } from "./arms-checkout.ts";
import { startArms } from "../sessions/start-arms.ts";
import { hotfixArms } from "../sessions/hotfix-arm.ts";
import { prototypeArms } from "../sessions/prototype.ts";
import { help } from "./usage.ts";

/** The front door's start: replaces the process with FILE, ARGV (its first: the program's name) and ENV. */
export type Start = (file: string, argv: string[], env: Env, opts?: { runs?: boolean }) => never;

/** A ts command: its word as typed, its arguments, where it runs and the start; its exit code. */
export type Command = (word: string, args: string[], facts: Here, start: Start) => number;

/** Each ts command's name (its entry's, not another spelling) to its function. */
export const commands: ReadonlyMap<string, Command> = new Map<string, Command>([
  ["help", help],
  ...arms,
  ...checkoutArms,
  ...startArms,
  ...hotfixArms,
  ...prototypeArms,
]);
