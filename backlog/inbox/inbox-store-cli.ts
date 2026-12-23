// The store CLI (the inbox session's entry point), run by path; under node_modules the ts hook
// in NODE_OPTIONS (bin/risa, loops/shared/lib.sh) lets Node run it.
//
//   node <tool>/backlog/inbox/inbox-store-cli.ts <add|edit|move|remove|list> --project <name> …
//   node <tool>/backlog/inbox/inbox-store-cli.ts projects [--no-fetch]
//
// `projects` prints storeProjectList's, one a line: the name `--project` takes, its
// config's name and its main checkout, tab-separated (the last two empty for a store
// file with no repo on this machine): the inbox session's prompt lists them, and
// `prd inbox` opens the session from home.ts's inbox keeper's checkout. `--no-fetch` reads the
// clone's last copy.
// The inbox commands (inbox-commands.ts) on the store file `<name>.md`, from
// any folder, inside a repo or not: it needs no project config. The store is
// findStoreRepo's. When a machine config repo's inbox file is that one, its config is
// the one read (the ids' form) and its backlog (storage/homes.ts: the store's copy
// with inbox.planning, else its main checkout's) joins the look-alikes;
// else the tool's own config is read and only the store's lines are compared.
// Arguments after the verb are `backlog inbox`'s; exit 3 on a look-alike, 1 on a refusal.
import { userInfo } from "node:os";
import { commandName, loadConfigOrExit } from "../../loops/config/config.ts";
import { MachineConfigError } from "../../loops/config/machine.ts";
import { isMain } from "../../loops/shared/is-main.mjs";
import { NAME, StoreError } from "../../loops/store/private-store-read.ts";
import {
  findStoreRepo,
  storeFor,
  storeProjectList,
  storeProjects,
} from "../../loops/store/private-store-write.ts";
import { archiveText, backlogText } from "../storage/homes.ts";
import { formOf } from "../form.ts";
import { BacklogError, parse } from "../items.ts";
import { storeInbox } from "./inbox-commands.ts";
import { LookAlikeStop, lookAlikeLine } from "./inbox-edit.ts";

async function cli(argv: string[]): Promise<void> {
  const [verb, ...rest] = argv;
  if (verb === "projects") {
    const bad = rest.find((a) => a !== "--no-fetch");
    if (bad) throw new StoreError(`${bad}: unknown option (projects [--no-fetch])`);
    for (const p of storeProjectList(findStoreRepo(), { fetch: !rest.includes("--no-fetch") }))
      console.log([p.project, p.name ?? "", p.main ?? ""].join("\t"));
    return;
  }
  const pos: string[] = [];
  const opts: Record<string, string | boolean | undefined> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    if (key === "anyway") opts.anyway = true;
    else if (["project", "details", "to"].includes(key) && rest[i + 1] !== undefined) opts[key] = rest[++i];
    else
      throw new StoreError(
        `${a}: ${["project", "details", "to"].includes(key) ? "needs a value" : "unknown option"}`,
      );
  }
  const verbs = ["add", "edit", "move", "remove", "list"];
  if (!verbs.includes(verb) || typeof opts.project !== "string")
    throw new StoreError(
      `usage: inbox-store-cli.ts <${verbs.join("|")}> --project <name> [arguments…] | projects [--no-fetch]`,
    );
  const file = `${opts.project}.md`;
  if (!NAME.test(file)) throw new StoreError(`${file}: not an inbox file (a name like risa.md)`);
  const repo = findStoreRepo();
  const project = storeProjects().find((p) => p.repo === repo && p.file === file) ?? null;
  // The ids' form: the project's own when it is here, else the tool's.
  const form = formOf(project?.config ?? loadConfigOrExit(commandName("backlog")).config);
  /** The project's backlog and archive items, from where its backlog lives (storage/homes.ts). */
  const pool = () => {
    if (!project) return [];
    const items = (text: string | null) => (text === null ? [] : parse(form, text, { lenient: true }).items);
    return [
      ...items(backlogText(project.config, project.main, { env: process.env })),
      ...items(archiveText(project.config, project.main, { env: process.env })).map((i) => ({
        ...i,
        archived: true,
      })),
    ];
  };
  const by = process.env.BACKLOG_BY || userInfo().username || "unknown";
  try {
    for (const line of storeInbox(
      { form, store: storeFor(repo), file, by, pool },
      verb === "list" ? undefined : verb,
      pos,
      opts,
    ))
      console.log(line);
  } catch (e) {
    if (e instanceof LookAlikeStop) {
      console.error("inbox-store: this looks like what's already filed or in the inbox; nothing was added:");
      for (const m of e.matches) console.error(`  ${lookAlikeLine(m)}`);
      console.error("Rerun with --anyway to add it all the same.");
      process.exit(3);
    }
    if (e instanceof BacklogError) {
      console.error(`inbox-store: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

/** The store CLI on ARGV (run directly): a store or machine config fault prints and exits 1. */
export async function main(argv: string[]): Promise<void> {
  try {
    await cli(argv);
  } catch (e) {
    if (!(e instanceof StoreError || e instanceof MachineConfigError)) throw e;
    console.error(`inbox-store: ${e.message.replace(/\n/g, "; ")}`);
    process.exit(1);
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
