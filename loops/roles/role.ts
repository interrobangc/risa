// What a role gets (describe.ts), for shell callers: every fact comes by argument.
//
//   node role.ts <role> --when <occasion> [<fact>…]
//   node role.ts --name <session name> [--kind <kind>] [--role <role>] --when <occasion> [<fact>…]
//     prints key=value lines, a list joined by commas and what there is none of left empty:
//       kind, project, login, machine (what it counts as), soft, urgent, hard,
//       settings_tab, settings_background, drops, attended (yes or empty), hands_off,
//       model_<provider>, model_by_<provider> (who chose it, asked or row; no line: neither), tools_<provider> (used without asking) and only_<provider> (the only ones
//       it has; no line: every tool).
//     With --name, the kind is KIND, else the name's, and four lines go first: name_topic (the topic
//     it works on; none for a side job's or a labelled backlog session's), name_n (a slice's number),
//     role_kind (the kind ROLE goes with; empty: no such role) and table (the entry read). Exit 3
//     when there is no kind a session is named for.
//   The facts: --flags '<JSON list>', --asked <model>, --configured <model>, --recorded
//     <provider>:<model>, --recorded-by <asked|row> (who chose that one), --own <provider>[:<model>] (the machine's entry), --only <tools>, --keep
//     <drops> (the project's), --by <starter>.
//     Exit 2 on a bad argument or a role the table lacks.
import { isMain } from "../shared/is-main.mjs";
import type { AgentCli } from "../config/machine.ts";
import { describe, isRole, readName, roleOfSession, topicWorkedOn } from "./describe.ts";
import type { ModelBy, Occasion, RoleFacts } from "./describe.ts";
import { ROLES } from "./table.ts";
import type { Role } from "./table.ts";

const OCCASIONS: readonly string[] = ["open", "reopen", "rotate", "request", "job"] satisfies Occasion[];
const OPTIONS = "name kind role when flags asked configured recorded recorded-by own only keep by".split(" ");
const USAGE = `usage: role.ts <role>|--name <session name> [--kind <kind>] [--role <role>] --when <${OCCASIONS.join("|")}> [--flags '<JSON list>'] [--asked|--configured <model>] [--recorded|--own <provider>:<model>] [--recorded-by <asked|row>] [--only|--keep <list>] [--by <starter>]`;

/** A name no session kind has, and none given. */
export class NoKind extends Error {}

const entryOf = (name: string | undefined): Role | null => (isRole(name) ? ROLES[name] : null);

/** The kind ROLE goes with when it is one a session of that kind may have, else "". */
function kindOfRole(role: string | undefined): string {
  const entry = entryOf(role);
  return entry?.kind && entry !== entryOf(entry.kind) ? entry.kind : "";
}

const modelOf = (text: string | undefined): [AgentCli, string] | null => {
  const m = /^([a-z]+)(?::(.+))?$/.exec(text ?? "");
  return m ? [m[1] as AgentCli, m[2] ?? ""] : null;
};

/** The lines for ARGS; throws on a bad one, and NoKind. */
export function roleLines(args: readonly string[]): string[] {
  const given = args[0]?.startsWith("--") ? undefined : args[0];
  const opts: Record<string, string> = {};
  for (let i = given === undefined ? 0 : 1; i < args.length; i += 2) {
    const option = (args[i] ?? "").replace(/^--/, "");
    const value = args[i + 1];
    if (!OPTIONS.includes(option) || value === undefined) throw new Error(USAGE);
    opts[option] = value;
  }
  const flags: unknown = JSON.parse(opts.flags || "[]");
  const by = opts["recorded-by"] || undefined;
  if (by !== undefined && by !== "asked" && by !== "row") throw new Error(USAGE);
  if (!given === !opts.name || !OCCASIONS.includes(opts.when ?? "") || !Array.isArray(flags))
    throw new Error(USAGE);
  const lines: [string, unknown][] = [];
  let role = given ?? "";
  if (opts.name) {
    const parts = readName(opts.name);
    const kind = opts.kind || parts?.kind;
    if (!kind || entryOf(kind)?.kind !== kind || !entryOf(kind)?.names) throw new NoKind(kind ?? "");
    role = roleOfSession(kind, opts.role);
    lines.push(["name_topic", topicWorkedOn(opts.name)], ["name_n", parts?.n]);
    lines.push(["role_kind", kindOfRole(opts.role)], ["table", role]);
  }
  const [recorded, own] = [modelOf(opts.recorded), modelOf(opts.own)];
  const facts: RoleFacts = {
    when: opts.when as Occasion,
    flags: flags.map(String),
    asked: opts.asked,
    configured: opts.configured,
    recorded: recorded && { provider: recorded[0], model: recorded[1], by: by as ModelBy | undefined },
    machine: own && { cli: own[0], model: own[1] },
    tools: opts.only,
    by: opts.by,
  };
  const { as } = describe(role, facts);
  const gets = describe(role, {
    ...facts,
    roles: { [as.project]: { session: { keep: (opts.keep ?? "").split(",") } } },
  });
  lines.push(["kind", gets.kind], ["project", as.project], ["login", as.login], ["machine", as.machine]);
  lines.push(...Object.entries(gets.limits));
  lines.push(["settings_tab", gets.settings.tab], ["settings_background", gets.settings.background]);
  lines.push(["drops", gets.drops], ["attended", gets.attended ? "yes" : ""], ["hands_off", gets.handsOff]);
  for (const [provider, model] of Object.entries(gets.model)) lines.push([`model_${provider}`, model]);
  for (const [provider, chose] of Object.entries(gets.modelBy)) lines.push([`model_by_${provider}`, chose]);
  for (const [provider, { allowed, only }] of Object.entries(gets.tools)) {
    lines.push([`tools_${provider}`, allowed]);
    if (only) lines.push([`only_${provider}`, only]);
  }
  return lines.map(([key, value]) => `${key}=${value ?? ""}`);
}

if (isMain(import.meta.url)) {
  try {
    console.log(roleLines(process.argv.slice(2)).join("\n"));
  } catch (e) {
    if (e instanceof NoKind) process.exit(3);
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
}
