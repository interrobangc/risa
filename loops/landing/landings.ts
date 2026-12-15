// Landing reports: what a landing leaves for the user to try, kept in the inbox store's
// `to-test-<folder>/` folder (backlog/landing-home.ts) when the project keeps its
// planning there (`inbox.planning`). It works from any folder, in a repo or not:
// `--project` names a project of this machine's config (its store name or its config's
// name), else the current checkout's config is read (RISA_CONFIG when set).
//
//   risa landings list [--json] [--project <name>] [--limit <n>] [--no-fetch]
//                      names, newest first; --json: [{name, date, topic}]
//   risa landings show <name> [--json] [--project <name>] [--no-fetch]
//                      the report's text; --json: {name, project, text}
//   risa landings write --name <stem> --from <file> [--project <name>]
//                      land's write: prints the name written (a free one, -2, -3; the
//                      same text already there prints its name, writing nothing)
//   risa landings append <name> --text <line> [--project <name>]
//                      land's append of one line (the flakes-retry bullet)
//
// Without a store home (no inbox.planning): list and show say so and exit 1; write and
// append exit 3, writing nothing, so land falls back to its checkout file. A refusal,
// a StoreError, a ConfigError or a MachineConfigError exits 1.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  LandingRefusal,
  appendLanding,
  landingText,
  landingsPath,
  listLandings,
  writeLanding,
} from "../../backlog/landing-home.ts";
import { StoreError } from "../../backlog/inbox-store-read.ts";
import { findStoreRepo, storeFor, storeProjects } from "../../backlog/inbox-store-write.ts";
import { ConfigError, checkoutRoot, configPath, loadConfig, storeNameOf } from "../config/config.ts";
import { MachineConfigError, configFor, mainOf } from "../config/machine.ts";

const USAGE =
  "usage: risa landings list [--json] [--project <name>] [--limit <n>] [--no-fetch] | show <name> [--json] [--project <name>] | write --name <stem> --from <file> | append <name> --text <line>";
const VERBS = ["list", "show", "write", "append"];
const WRITES = ["write", "append"];
/** Each option and the verbs that take it; a value option's value follows it. */
const OPTIONS = {
  "--json": { verbs: ["list", "show"], value: false },
  "--no-fetch": { verbs: ["list", "show"], value: false },
  "--project": { verbs: VERBS, value: true },
  "--limit": { verbs: ["list"], value: true },
  "--name": { verbs: ["write"], value: true },
  "--from": { verbs: ["write"], value: true },
  "--text": { verbs: ["append"], value: true },
};

/** The exit code a write with no store home takes, so land falls back. */
export const NO_STORE_WRITE = 3;

/** A command this module refuses: exit CODE (1, or NO_STORE_WRITE). */
export class LandingsExit extends Error {
  declare code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.name = "LandingsExit";
    this.code = code;
  }
}

/**
 * The config whose reports to read: --project's (a machine config repo by its store
 * name or config name; one the store holds but this machine doesn't is read by its
 * store name), else RISA_CONFIG's, else CWD's checkout's. FETCH false reads the store's
 * file list from the last fetched copy (--no-fetch).
 */
function configOf(
  project: string | undefined,
  env: Record<string, string | undefined>,
  cwd: string,
  fetch: boolean,
): Record<string, any> {
  if (project !== undefined) {
    const known = storeProjects({ env });
    const hit = known.find((p) => storeNameOf(p.config) === project) ?? known.find((p) => p.name === project);
    if (hit) return hit.config;
    const repo = findStoreRepo({ env });
    if (!/^[\w][\w.-]*$/.test(project) || !storeFor(repo, { env }).files({ fetch }).includes(`${project}.md`))
      throw new LandingsExit(`${project}: no such project here or in the inbox store`);
    return { name: project, inbox: { repo, planning: true } };
  }
  if (env.RISA_CONFIG) return loadConfig({ path: configPath(env, cwd), env }).config;
  const top = checkoutRoot(cwd);
  if (!top) throw new LandingsExit(`not in a project: give --project <name>`);
  return loadConfig({ path: configFor({ top, main: mainOf(top) ?? top }), env }).config;
}

/**
 * Runs one `risa landings` command. Throws a LandingsExit (its code), a LandingRefusal,
 * StoreError, ConfigError or MachineConfigError; the CLI exits 1 on the others. ARGV is
 * the arguments after `landings`.
 */
export function landings(
  argv: string[],
  {
    env = process.env,
    cwd = process.cwd(),
    out = (text: string) => process.stdout.write(text),
    log = (line: string) => console.error(line),
  }: {
    env?: Record<string, string | undefined>;
    cwd?: string;
    out?: (text: string) => void;
    log?: (line: string) => void;
  } = {},
) {
  const [verb, ...rest] = argv;
  if (!VERBS.includes(verb)) throw new LandingsExit(USAGE);
  const pos: string[] = [];
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const spec = OPTIONS[a as keyof typeof OPTIONS];
    if (!spec || !spec.verbs.includes(verb)) throw new LandingsExit(`${a}: unknown option (${USAGE})`);
    if (!spec.value) opt[a] = true;
    else {
      if (rest[i + 1] === undefined) throw new LandingsExit(`${a} needs a value`);
      opt[a] = rest[++i];
    }
  }
  const arity = verb === "list" || verb === "write" ? 0 : 1;
  if (pos.length !== arity) throw new LandingsExit(USAGE);
  if (verb === "write" && (opt["--name"] === undefined || opt["--from"] === undefined))
    throw new LandingsExit(`write needs --name <stem> and --from <file>`);
  if (verb === "append" && opt["--text"] === undefined) throw new LandingsExit(`append needs --text <line>`);
  let limit: number | undefined;
  if (opt["--limit"] !== undefined) {
    limit = Number(opt["--limit"]);
    if (!Number.isInteger(limit) || limit < 1)
      throw new LandingsExit(`--limit ${opt["--limit"]}: not a whole number above 0`);
  }
  const json = opt["--json"] === true;
  const fetch = opt["--no-fetch"] !== true;

  const config = configOf(opt["--project"] as string | undefined, env, cwd, fetch);
  if (!landingsPath(config)) {
    const msg = `${config.name}: no landing reports in the inbox store (no inbox.planning)`;
    if (WRITES.includes(verb)) throw new LandingsExit(`${msg}; nothing was written`, NO_STORE_WRITE);
    throw new LandingsExit(`${msg}; land writes them to the main checkout's to-test/ folder`);
  }

  if (verb === "list") {
    const all = listLandings(config, { env, fetch });
    const shown = limit === undefined ? all : all.slice(0, limit);
    if (json) out(`${JSON.stringify(shown)}\n`);
    else if (!all.length) out("no landing reports\n");
    else for (const { name } of shown) out(`${name}\n`);
    return;
  }

  if (verb === "show") {
    const [name] = pos;
    const text = landingText(config, name, { env, fetch });
    if (text === null)
      throw new LandingsExit(`${name}: no such landing report (risa landings list names them)`);
    const bare = name.replace(/\.md$/, "");
    out(json ? `${JSON.stringify({ name: bare, project: storeNameOf(config), text })}\n` : text);
    return;
  }

  if (verb === "write") {
    const from = opt["--from"] as string;
    let text;
    try {
      text = readFileSync(from, "utf8");
    } catch (e) {
      throw new LandingsExit(`${from}: can't read it (${e instanceof Error ? e.message : e})`);
    }
    out(`${writeLanding(config, opt["--name"] as string, text, { env, log })}\n`);
    return;
  }

  appendLanding(config, pos[0], opt["--text"] as string, { env, log });
}

// ---- CLI ---------------------------------------------------------------------

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path that resolves: not run directly
    return false;
  }
};

if (isMain()) {
  const argv = process.argv.slice(2);
  try {
    landings(argv);
  } catch (e) {
    if (!(
      e instanceof LandingsExit ||
      e instanceof LandingRefusal ||
      e instanceof StoreError ||
      e instanceof ConfigError ||
      e instanceof MachineConfigError
    ))
      throw e;
    let msg = e.message.replace(/\n/g, "; ");
    if (WRITES.includes(argv[0]) && !/nothing was written/.test(msg)) msg += "; nothing was written";
    console.error(`landings: ${msg}`);
    process.exit(e instanceof LandingsExit ? e.code : 1);
  }
}
