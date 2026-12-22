// What a role gets (describe.ts), for shell callers: every fact comes by argument.
//
//   node role.ts <role> --when <occasion> [--flags '<JSON list>']
//     prints key=value lines: `model_<provider>=<model>` for each provider one is wanted of.
//     Exit 2 on a bad argument or a role the table lacks.
import { isMain } from "../shared/is-main.mjs";
import { describe } from "./describe.ts";
import type { Occasion } from "./describe.ts";

const OCCASIONS: readonly string[] = ["open", "reopen", "rotate", "request", "job"] satisfies Occasion[];
const USAGE = `usage: role.ts <role> --when <${OCCASIONS.join("|")}> [--flags '<JSON list>']`;

/** The lines for ARGS; throws on a bad one. */
export function roleLines(args: readonly string[]): string[] {
  const [role, ...rest] = args;
  let when = "";
  let flags: unknown = [];
  for (let i = 0; i < rest.length; i += 2) {
    const value = rest[i + 1];
    if (value === undefined) throw new Error(USAGE);
    if (rest[i] === "--when") when = value;
    else if (rest[i] === "--flags") flags = JSON.parse(value || "[]");
    else throw new Error(USAGE);
  }
  if (!role || !OCCASIONS.includes(when) || !Array.isArray(flags)) throw new Error(USAGE);
  const { model } = describe(role, { when: when as Occasion, flags: flags.map(String) });
  return Object.entries(model).map(([provider, name]) => `model_${provider}=${name}`);
}

if (isMain(import.meta.url)) {
  try {
    console.log(roleLines(process.argv.slice(2)).join("\n"));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
}
