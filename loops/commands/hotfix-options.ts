// A hotfix start's name, its options and who started it (hotfix-arm.ts), and how the start refuses.
import type { Env } from "./here.ts";
import { refuse } from "./arms-base.ts";
import { describe } from "../roles/door.ts";

/** A bash exit (`die`, errexit): the code the command ends with. */
export class Exit {
  code: number;
  constructor(code: number) {
    this.code = code;
  }
}

const RESERVED = ["list", "help", "rm", "show", "status"];

/**
 * COMMAND's refusal of NAME (hotfix, prototype), or "": one of the command's own words, or a
 * name commands/new.sh's worktree rule refuses.
 */
export const nameRefusal = (command: string, name: string): string =>
  RESERVED.includes(name) || !/^[a-z0-9][a-z0-9-]*$/.test(name)
    ? `${command}: refused "${name}": a ${command} name is lowercase letters, digits and dashes, starting with a letter or digit, and none of ${RESERVED.join(", ")}`
    : "";

/** `die`: TEXT on stderr, and the command ends with 1. */
export function die(text: string): never {
  throw new Exit(refuse(text));
}

/** Whether ENV is a session's, on any program: Claude Code's own mark, or the name Risa starts each with. */
const inSession = (env: Env): boolean => !!(env.CLAUDECODE || env.RISA_SESSION_NAME || env.RISA_SESSION);

/**
 * Who started a hotfix given no --by: the user only from a terminal (stdin and stdout both TTYs)
 * outside a session, else an agent, whose start runs through (RISA-2446).
 */
export function defaultStarter(stdinTTY: boolean, stdoutTTY: boolean, env: Env): "user" | "agent" {
  return stdinTTY && stdoutTTY && !inSession(env) ? "user" : "agent";
}

export type HotfixOptions = {
  open: boolean;
  /** The fix's text, "" for none. */
  fix: string;
  model: string;
  /** Whether --model named it: it wins over the followed topic's. */
  modelGiven: boolean;
  /** The topic this is a small follow-up of, "" for none: its builder's model (hotfix-follow.ts, RISA-5242). */
  follows: string;
  /** Who started it, "" when not said; `--interactive` says the user did. */
  by: string;
  /** The user can't wait: a backlog-kind session opens it itself, with no coordinator live. */
  now: boolean;
  /** The item given, "" for none. */
  item: string;
};

/** REST's options for the hotfix NAME, started with ENV, or its refusal. */
export function hotfixOptions(name: string, rest: string[], env: Env): HotfixOptions {
  let open = false;
  let fix = "";
  let model = describe("hotfix", { when: "open" }).model.claude ?? "";
  let modelGiven = false;
  let by = "";
  let item = "";
  let follows = "";
  let interactive = false;
  let now = false;
  const modelNeeds = "hotfix: --model needs a model name (e.g. opus)";
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    const next = rest[i + 1] ?? "";
    if (a === "--open") open = true;
    else if (a === "--interactive") interactive = true;
    else if (a === "--now") now = true;
    else if (a === "--by") {
      // The arm's two shifts: a last --by leaves none for the second, and errexit ends it.
      if (i + 1 >= rest.length) throw new Exit(1);
      by = next;
      i++;
    } else if (a.startsWith("--by=")) by = a.slice("--by=".length);
    else if (a === "--item") {
      if (next === "" || next.startsWith("-")) die("hotfix: --item needs an item id");
      item = next;
      i++;
    } else if (a.startsWith("--item=")) item = a.slice("--item=".length);
    else if (a === "--follows") {
      if (next === "" || next.startsWith("-")) die("hotfix: --follows needs a topic");
      follows = next;
      i++;
    } else if (a.startsWith("--follows=")) {
      follows = a.slice("--follows=".length);
      if (follows === "") die("hotfix: --follows needs a topic");
    } else if (a === "--model") {
      if (next === "" || next.startsWith("-")) die(modelNeeds);
      model = next;
      modelGiven = true;
      i++;
    } else if (a.startsWith("--model=")) {
      model = a.slice("--model=".length);
      if (model === "") die(modelNeeds);
      modelGiven = true;
    } else if (a.startsWith("-"))
      die(
        `hotfix: unknown option ${a} (--open, --interactive, --now, --model <m>, --by <who>, --item <id>, --follows <topic>)`,
      );
    else {
      if (fix !== "") die("hotfix: give the fix as one quoted argument");
      fix = a;
    }
  }
  // The name, before any worktree, branch or install (RISA-1654): one of the command's own
  // words (`hotfix list` once made .loops/hotfix-list) or a name commands/new.sh's worktree rule refuses.
  const badName = nameRefusal("hotfix", name);
  if (badName) die(badName);
  if (!["user", "coordinator", "tender", "orchestrator", "agent", ""].includes(by))
    die(`hotfix: --by user, coordinator, tender, orchestrator or agent, not '${by}'`);
  if (interactive && by) die("hotfix: --interactive says the user started it: give no --by with it");
  // An agent's word that the user started it is the mark they ask for by name (RISA-5728).
  if (by === "user" && inSession(env))
    die(
      "hotfix: --by user is a terminal's: on the user's word \"interactive\" pass --interactive; else no --by",
    );
  return { open, fix, model, modelGiven, follows, by: interactive ? "user" : by, now, item };
}
