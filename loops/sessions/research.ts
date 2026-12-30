// Research notes: what a session worked out, kept in the inbox store's `research/`
// folder (`research/<topic>.md`), so it outlives the session without landing in a
// project's repo. The store module (loops/store/private-store-read.ts and private-store-write.ts) runs every git command;
// this module only asks it (`read`, `write`, `notes`). It works from any folder, in a
// repo or not, on the store findStoreRepo finds.
//
//   risa research list [--no-fetch]            topic, last-changed date, first `# ` heading
//   risa research show <topic> [--no-fetch]    the note's text
//   risa research edit <topic> [--from <file>] [--over <file>]
//                                              replaces the note (stdin with no --from); --over: only
//                                              while it is still what the file holds, as `show` gave it
//                                              (an empty file: while there is no note)
//   risa research append <topic> [--from <file> | "<text>"]
//                                              adds `## <date> · <project> on <machine>`
//                                              and the text at the end of the tip's copy
//
// Each write is one store commit, `research(<topic>): edit|append from <project> on
// <machine>`: the project is the current repo's config name (`—` outside one), the
// machine home.ts's machineName. A refusal, a StoreError or a MachineConfigError
// exits 1; for a write, saying nothing was written.
import { readFileSync, realpathSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StoreError } from "../store/private-store-read.ts";
import { findStoreRepo, storeFor } from "../store/private-store-write.ts";
import { checkoutRoot, loadConfig } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { MachineConfigError, configFor, mainOf } from "../config/machine.ts";

/** The store folder holding the notes. */
export const FOLDER = "research";
/** A topic's form: the note is `research/<topic>.md`. */
export const TOPIC = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The project name outside a repo whose config loads. */
export const NO_PROJECT = "—";

/** A command this module refuses (a bad topic or option, an unknown note, empty text). */
export class ResearchRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchRefusal";
  }
}

const USAGE =
  'usage: risa research list [--no-fetch] | show <topic> [--no-fetch] | edit <topic> [--from <file>] [--over <file>] | append <topic> [--from <file> | "<text>"]';
const WRITES = ["edit", "append"];

/** A date's local YYYY-MM-DD. */
export const dayOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** A note's first `# ` heading's text, "" with none. */
export const headingOf = (text: string) => /^# +(.*)$/m.exec(text)?.[1]?.trim() ?? "";

/**
 * The name of the project CWD is in: its checkout's config's name (a worktree with
 * none reads its main checkout's), else NO_PROJECT.
 */
export function projectName(cwd: string, env: Record<string, string | undefined>) {
  const top = checkoutRoot(cwd);
  if (!top) return NO_PROJECT;
  try {
    return loadConfig({ path: configFor({ top, main: mainOf(top) ?? top }), env }).config.name || NO_PROJECT;
  } catch {
    return NO_PROJECT;
  }
}

/**
 * The text an append leaves: the tip's copy (null: none yet), then the dated section.
 * HEADING is the `## …` line.
 */
export const appended = (base: string | null, heading: string, text: string) => {
  const section = `${heading}\n\n${text.replace(/\s+$/, "")}\n`;
  if (base === null || !base.trim()) return section;
  return `${base.replace(/\n*$/, "\n")}\n${section}`;
};

/** FILE's text; a ResearchRefusal when it can't be read. */
function textOf(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    throw new ResearchRefusal(`${file}: can't read it (${e instanceof Error ? e.message : e})`);
  }
}

/** stdin's text, or null when it is a terminal (nothing piped in). */
const processStdin = () => (process.stdin.isTTY ? null : readFileSync(0, "utf8"));

/** Writes TEXT whole to standard output by descriptor; quiet when the reader has gone (a closed pipe). */
function print(text: string): void {
  const buf = Buffer.from(text);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(1, buf, at);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPIPE") throw e;
  }
}

/**
 * Runs one `risa research` command. Throws a ResearchRefusal, StoreError or
 * MachineConfigError; the CLI exits 1 on each. ARGV is the arguments after `research`;
 * STDIN gives the piped text, null for a terminal.
 */
export function research(
  argv: string[],
  {
    env = process.env,
    cwd = process.cwd(),
    now = new Date(),
    stdin = processStdin,
    out = print,
    log = (line) => console.error(line),
  }: {
    env?: Record<string, string | undefined>;
    cwd?: string;
    now?: Date;
    stdin?: () => string | null;
    out?: (text: string) => void;
    log?: (line: string) => void;
  } = {},
) {
  const [verb, ...rest] = argv;
  const pos: string[] = [];
  let fetch = true;
  let from: string | undefined;
  let over: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--no-fetch" && (verb === "list" || verb === "show")) fetch = false;
    else if (a === "--from" && WRITES.includes(verb)) {
      if (rest[i + 1] === undefined) throw new ResearchRefusal(`--from needs a file`);
      from = rest[++i];
    } else if (a === "--over" && verb === "edit") {
      if (rest[i + 1] === undefined) throw new ResearchRefusal(`--over needs a file`);
      over = rest[++i];
    } else if (a.startsWith("--")) throw new ResearchRefusal(`${a}: unknown option (${USAGE})`);
    else pos.push(a);
  }
  const arity = verb === "list" ? 0 : verb === "append" && from === undefined ? [1, 2] : 1;
  const fits = Array.isArray(arity) ? arity.includes(pos.length) : pos.length === arity;
  if (!["list", "show", ...WRITES].includes(verb) || !fits) throw new ResearchRefusal(USAGE);

  if (verb === "list") {
    const store = storeFor(findStoreRepo({ env }), { env });
    const notes = store.notes(FOLDER, { fetch });
    if (!notes.length) out("no research notes\n");
    const texts = store.readMany(
      notes.map(({ name }) => `${FOLDER}/${name}`),
      { fetch: false },
    );
    for (const { name, changed } of notes) {
      const text = texts[`${FOLDER}/${name}`] ?? "";
      out(`${[name.replace(/\.md$/, ""), changed, headingOf(text)].join("\t")}\n`);
    }
    return;
  }

  const [topic, given] = pos;
  if (!TOPIC.test(topic))
    throw new ResearchRefusal(`${topic}: not a topic (lowercase letters, digits and dashes, up to 64)`);
  const file = `${FOLDER}/${topic}.md`;

  if (verb === "show") {
    const text = storeFor(findStoreRepo({ env }), { env }).read(file, { fetch });
    if (text === null)
      throw new ResearchRefusal(`${topic}: no such research note (risa research list names them)`);
    out(text);
    return;
  }

  /** The text to write: --from's file, the argument (append), else stdin. */
  let text;
  if (from !== undefined) text = textOf(from);
  else if (given !== undefined) text = given;
  else {
    const piped = stdin();
    if (piped === null)
      throw new ResearchRefusal(`${verb} ${topic}: no text (give --from <file>, or pipe it in)`);
    text = piped;
  }
  if (!text.trim()) throw new ResearchRefusal(`${verb} ${topic}: the text is empty`);

  const was = over === undefined ? null : textOf(over);
  /** The new text, on the tip's own copy each time the store tries: so nothing written since is lost. */
  const replaced = (base: string | null) => {
    if (was !== null && (base ?? "") !== was)
      throw new ResearchRefusal(
        `${topic}: changed since ${over}; nothing written: show it again and merge again`,
      );
    return text;
  };

  const project = projectName(cwd, env);
  const machine = machineName(env);
  const store = storeFor(findStoreRepo({ env }), { env });
  const heading = `## ${dayOf(now)} · ${project} on ${machine}`;
  const edit = verb === "edit" ? replaced : (base: string | null) => appended(base, heading, text);
  const commit = store.write(file, edit, `research(${topic}): ${verb} from ${project} on ${machine}`, {
    log,
  });
  out(
    commit
      ? `${topic}: ${verb === "edit" ? "edited" : "appended"} as ${commit.slice(0, 7)}\n`
      : `${topic}: unchanged; nothing written\n`,
  );
}

// ---- CLI ---------------------------------------------------------------------

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path to resolve: not run as the script
    return false;
  }
};

if (isMain()) {
  const argv = process.argv.slice(2);
  try {
    research(argv);
  } catch (e) {
    if (!(e instanceof ResearchRefusal || e instanceof StoreError || e instanceof MachineConfigError))
      throw e;
    let msg = e.message.replace(/\n/g, "; ");
    if (WRITES.includes(argv[0]) && !/nothing was written/.test(msg)) msg += "; nothing was written";
    console.error(`research: ${msg}`);
    process.exit(1);
  }
}
