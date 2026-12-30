// `session charter --from <file> --okayed "<the user's words>"` (RISA-1427): a lead saves the charter the user okayed,
// first or changed, in the area's note, and its project's coordinator and the user's backlog session are told. The
// order is: checked, marked on the lead's row, saved, then told. The row decides, and has the charter's hash, the user's
// words and who was told: the note is written, and a reader told, only while the row still has this charter, so of two
// saved at once the row's own is the one kept. Cut off anywhere, `session leads` says what is missing (charterStands),
// and the same command again, from another machine too, does only that.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { oneLine } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { findStoreRepo, storeFor } from "../store/private-store-write.ts";
import { leadNotes, leadOf, leadsProject, hasCharter, markChartered, markTold } from "./area-leads.ts";
import type { AreaLead } from "./area-leads.ts";
import { callingSession } from "./caller-identity.ts";
import { CAPTAIN_SESSION } from "./captain.ts";
import { COORDINATOR } from "./coordinator-live.ts";
import type { Send } from "./hand-over.ts";
import { areaOf, isLead } from "./lead-name.ts";
import { RequestError } from "./request-error.ts";
import { FOLDER, dayOf } from "./research.ts";

type Env = NodeJS.ProcessEnv;

/** What the lead's commands are handed: the send, and the project whose backlog chat MAIN's shares (null: its own). */
export type LeadGiven = {
  main: string;
  env: Env;
  send: () => Send | Promise<Send>;
  chat: (main: string, env: Env) => string | null | Promise<string | null>;
  now?: number;
};

/** The headings every charter has, each with text under it. */
export const HEADINGS = ["Owns", "Decides alone", "Brings to the user", "Done when"];
/** The longest charter: with the user's words it goes in one message whole (messaging's 2000 characters). */
const MAX_CHARTER = 1500;
const MAX_WORDS = 300;

const USAGE = () => `usage: ${toolCmd.prd} session charter --from <file> --okayed "<the user's words>"`;

/** Why TEXT is no charter, or null: each heading there once, with text under it, and short enough to be sent whole. */
export function charterProblem(text: string): string | null {
  const sections = text.split(/^(?=##? )/m).map((s) => {
    const [head = "", ...rest] = s.split("\n");
    return {
      head: head.trim(),
      body: rest
        .filter((l) => !/^#+ /.test(l))
        .join("\n")
        .trim(),
    };
  });
  for (const heading of HEADINGS) {
    const found = sections.filter(({ head }) => head === `## ${heading}`);
    if (!found.length) return `it has no heading \`## ${heading}\``;
    if (found.length > 1) return `it has the heading \`## ${heading}\` ${found.length} times`;
    if (!found[0]!.body) return `there is nothing under \`## ${heading}\``;
  }
  const { length } = text.trim();
  return length > MAX_CHARTER ? `it is ${length} characters, ${MAX_CHARTER} at most: shorten it` : null;
}

/** The charter's file and the user's words in ARGS. */
function given(args: string[]): { text: string; words: string } {
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const [flag = "", value = ""] = args.slice(i, i + 2);
    if (!["--from", "--okayed"].includes(flag) || flag in flags || !value.trim())
      throw new RequestError(USAGE());
    flags[flag] = value;
  }
  const { "--from": file, "--okayed": okayed } = flags;
  if (!file || !okayed) throw new RequestError(USAGE());
  const words = oneLine(okayed);
  if (words.length > MAX_WORDS)
    throw new RequestError(
      `--okayed takes the user's own words of their yes, ${MAX_WORDS} characters at most`,
    );
  let text: string;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (e) {
    throw new RequestError(`can't read the charter ${file}: ${oneLine((e as Error).message)}`);
  }
  const problem = charterProblem(text);
  if (problem) throw new RequestError(`${file} is no charter yet: ${problem}; nothing was saved`);
  return { text, words };
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const store = (env: Env) => storeFor(findStoreRepo({ env }), { env });
const fileOf = ({ project, area }: AreaLead) => `${FOLDER}/${leadNotes(project, area).charter}.md`;

/** Who is told of a charter: the project's coordinator, and the backlog session the user reads. */
const READERS = [COORDINATOR, CAPTAIN_SESSION];

/** What parts a charter's text from the user's words in its note. */
const OKAYED = "\n\n## Okayed by the user, ";
/** The charter's text in its NOTE. */
const textIn = (note: string) => note.slice(0, Math.max(0, note.lastIndexOf(OKAYED)));

/** Said after LEAD's date in the list when its charter was cut off as it was saved, and what to do; else "". */
export function charterStands(lead: AreaLead, env: Env): string {
  let note: string | null;
  try {
    note = store(env).read(fileOf(lead), { fetch: true });
  } catch (e) {
    return ` (its charter couldn't be read: ${oneLine(e instanceof Error ? e.message : String(e))})`;
  }
  if (note === null || hashOf(textIn(note)) !== lead.charterHash)
    return ", but its charter note isn't the one okayed then: a save was cut off, so it asks the user and saves it again";
  const left = READERS.filter((r) => !lead.told.includes(r));
  return left.length
    ? `, but the ${left.join(" and the ")} session has not been told: it saves its note's charter again, word for word, with the user's words there`
    : "";
}

/** The open lead this command runs in: MAIN's project's own, by its launch, never another project's of the same name. */
function callingLead(main: string, env: Env): AreaLead {
  const caller = callingSession(main, env);
  const area = caller && areaOf(caller.name);
  const here = !!caller?.main && realpathSync(caller.main) === realpathSync(main);
  if (!area || !here || !isLead(caller))
    throw new RequestError(
      `only a lead saves its own charter, in its own project, not ${caller?.name ?? "a terminal with no session"}: tell the lead in its chat`,
    );
  const lead = leadOf(leadsProject(env), area, { env });
  if (!lead) throw new RequestError(`${caller.name} was closed, so it has no charter to change`);
  // One closed while it was down or finishing its step, with a later lead of the area open since.
  if (caller.leadRequest !== lead.request)
    throw new RequestError(
      `this session isn't the lead of ${area} that is open now (${lead.request}), so it has no charter to change`,
    );
  return lead;
}

/** `session charter`. Throws when it is refused, or when a reader couldn't be told. */
export async function saveCharter(
  args: string[],
  { main, env, send, chat, now = Date.now() }: LeadGiven,
): Promise<void> {
  const { text, words } = given(args);
  const lead = callingLead(main, env);
  const { project, area, session } = lead;
  const note = leadNotes(project, area).charter;
  const moved = () =>
    new Error(
      `${session} was changed or closed meanwhile: see \`${toolCmd.prd} session leads\`, then run it again`,
    );
  const marked = markChartered(lead, { hash: hashOf(text), words }, now, { env });
  if (!marked) throw moved();
  // The same charter said again keeps the day and the words it was okayed with.
  const okayed = marked.charterWords ?? words;
  const kept = `${text}${OKAYED}${dayOf(new Date(marked.charteredAt ?? now))}\n\n> ${okayed}\n`;
  // Asked on each tip the note is written on: one marked before this push writes its note after it, or refuses it here.
  const own = () => {
    if (!hasCharter(marked, { env })) throw moved();
    return kept;
  };
  store(env).write(fileOf(lead), own, `research(${note}): the charter okayed by the user`);
  console.log(`Saved in ${note}.`);

  const what = marked.revision > 1 ? "changed its charter" : "has its charter";
  const message = `The lead of ${area} in ${project} (${session}) ${what}, okayed by the user: "${okayed}"\n\n${text}`;
  const put = await send();
  const failed: string[] = [];
  const tell = async (to: string, projectOf: () => string | Promise<string>) => {
    if (marked.told.includes(to)) return;
    const storeId = `lead-charter-${project}--${area}-${lead.request}-${marked.revision}-${to}`;
    try {
      if (!hasCharter(marked, { env })) throw moved();
      console.log(put({ main, project: await projectOf(), text: message, session, to, env, storeId }));
      markTold(marked, to, { env });
    } catch (e) {
      failed.push(`${to} (${oneLine(e instanceof Error ? e.message : String(e))})`);
    }
  };
  await tell(COORDINATOR, () => project);
  // A shared project's own mail for backlog goes to its coordinator, so the main project's is written to.
  await tell(CAPTAIN_SESSION, async () => (await chat(main, env)) ?? project);
  if (failed.length)
    throw new Error(
      `the charter is saved, but not told to ${failed.join(" or ")}: run the same command again, which tells only those left out`,
    );
}
