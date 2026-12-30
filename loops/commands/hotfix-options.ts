// A hotfix start's name, its options and who started it (hotfix-arm.ts), and how the start refuses.
import type { Env } from "./here.ts";
import { refuse } from "./arms-base.ts";
import { describe } from "../roles/door.ts";
import { type HotfixFlag, hotfixFlag, hotfixFlagList } from "./hotfix-flags.ts";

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

/** What a flag's value must be; ALWAYS: said of `<flag>=` with nothing after it too. */
const NEEDS: Partial<Record<HotfixFlag, { what: string; always?: boolean }>> = {
  "--model": { what: "a model name (e.g. opus)", always: true },
  "--follows": { what: "a topic", always: true },
  "--item": { what: "an item id" },
};

/** REST's options for the hotfix NAME, started with ENV, or its refusal. */
export function hotfixOptions(name: string, rest: string[], env: Env): HotfixOptions {
  let fix = "";
  const bare = new Set<HotfixFlag>();
  const values: Partial<Record<HotfixFlag, string>> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (!a.startsWith("-")) {
      if (fix !== "") die("hotfix: give the fix as one quoted argument");
      fix = a;
      continue;
    }
    const read = hotfixFlag(a);
    if (!read) die(`hotfix: unknown option ${a} (${hotfixFlagList()})`);
    const { flag, valued, given } = read;
    if (!valued) {
      bare.add(flag);
      continue;
    }
    // The arm's two shifts: a last --by leaves none for the second, and errexit ends it.
    if (flag === "--by" && given === undefined && i + 1 >= rest.length) throw new Exit(1);
    const value = given ?? rest[++i] ?? "";
    const needs = NEEDS[flag];
    if (needs && (given === undefined ? value === "" || value.startsWith("-") : value === "" && needs.always))
      die(`hotfix: ${flag} needs ${needs.what}`);
    values[flag] = value;
  }
  const interactive = bare.has("--interactive");
  const { "--by": by = "", "--item": item = "", "--follows": follows = "" } = values;
  const modelGiven = values["--model"] !== undefined;
  const model = values["--model"] ?? describe("hotfix", { when: "open" }).model.claude ?? "";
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
  return {
    ...{ open: bare.has("--open"), now: bare.has("--now"), fix, model, modelGiven, follows, item },
    by: interactive ? "user" : by,
  };
}
