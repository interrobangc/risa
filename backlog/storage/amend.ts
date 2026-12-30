// When a backlog write folds into dev's HEAD instead of adding a commit, and
// the messages either way. Pure: trunk-home.ts gathers the facts from git.
//
// Every backlog commit ends with trailers the tool writes and nothing else
// does:
//   Backlog-Tool: note, set     one line: each write's command, in order
//   Backlog-Ids: B-1, B-2       every id those writes covered (when any)
// A write amends HEAD only when every guard in shouldAmend holds; any doubt
// means a new commit.

export const TOOL_TRAILER = "Backlog-Tool";
export const IDS_TRAILER = "Backlog-Ids";
export const PREFIX = "chore(backlog): ";
/** HEAD must be younger than this to be amended. */
export const WINDOW_MS = 10 * 60 * 1000;
const SUBJECT_MAX = 72;

/**
 * The trunk backlog's own tracked files, the only ones a backlog commit changes: the
 * config's paths.backlog, paths.inbox (when set) and paths.archive. `risa upgrade`'s clean
 * step lets a trunk ahead of origin by these alone pass (RISA-3711). `config` is a valid one.
 */
export const backlogFiles = (config: Record<string, any>): string[] =>
  [config.paths.backlog, config.paths.inbox, config.paths.archive].filter(Boolean) as string[];

export interface AmendFacts {
  /** HEAD is a backlog commit (the subject prefix and the tool's trailers) */
  trailer: boolean;
  /** HEAD has exactly one parent */
  singleParent: boolean;
  /** HEAD changes only the backlog's files */
  onlyBacklogFiles: boolean;
  /** HEAD's author and committer times differ (amended or rebased by hand) */
  rewritten: boolean;
  /** HEAD's committer time, in ms */
  commitTime: number;
  /** in ms */
  now: number;
  /** another ref (a local branch, remote-tracking ref, tag or stash) or a detached worktree contains HEAD */
  containedElsewhere: boolean;
  /** HEAD isn't the commit read at the start of the write */
  moved: boolean;
  /** an item's commit field names HEAD */
  referenced: boolean;
}

/**
 * "amend" only when every guard holds; anything missing or odd is "new".
 */
export function shouldAmend(f: Partial<AmendFacts>): "amend" | "new" {
  if (f.trailer !== true || f.singleParent !== true || f.onlyBacklogFiles !== true) return "new";
  if (f.rewritten !== false || f.referenced !== false) return "new";
  if (f.containedElsewhere !== false || f.moved !== false) return "new";
  if (!Number.isFinite(f.commitTime) || !Number.isFinite(f.now)) return "new";
  const age = (f.now as number) - (f.commitTime as number);
  return age >= 0 && age < WINDOW_MS ? "amend" : "new";
}

/** "B-1, B-2, B-3 +2": the ids, shortened past three. */
export const idList = (ids: string[]) =>
  ids.length <= 3 ? ids.join(", ") : `${ids.slice(0, 3).join(", ")} +${ids.length - 3}`;

/**
 * One write: `tool` is the command, `ids` the items it covered, `text` what
 * goes after the prefix in its subject, `lines` its body lines.
 */
export interface Write {
  tool: string;
  ids: string[];
  text: string;
  lines: string[];
}

const subjectOf = (text: string) => `${PREFIX}${text}`.slice(0, SUBJECT_MAX);
// One Backlog-Tool line however many writes the commit holds (B-767); older
// commits wrote a line per write, and parseMessage still reads those.
const trailers = (tools: string[], ids: string[]) => [
  `${TOOL_TRAILER}: ${tools.join(", ")}`,
  ...(ids.length ? [`${IDS_TRAILER}: ${ids.join(", ")}`] : []),
];
const unique = <T>(xs: T[]) => [...new Set(xs)];

/** The message of a commit holding one write. */
export function writeMessage(w: Write): string {
  const ids = unique(w.ids);
  return [subjectOf(w.text), w.lines.join("\n"), trailers([w.tool], ids).join("\n")]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A commit message, read back. `tools` is empty unless it's a backlog
 * commit. `blocks` are its writes' descriptions (text, then body lines).
 */
export function parseMessage(raw: string) {
  const [subject = "", ...rest] = raw.replace(/\s+$/, "").split("\n");
  const paragraphs = rest
    .join("\n")
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean);
  const last = (paragraphs.at(-1) ?? "").split("\n");
  const re = new RegExp(`^(${TOOL_TRAILER}|${IDS_TRAILER}): (.*)$`);
  const isTrailers = last.length > 0 && last.every((l) => re.test(l));
  const tools: string[] = [];
  const ids: string[] = [];
  if (isTrailers)
    for (const l of last) {
      const [, key, value] = re.exec(l) as RegExpExecArray;
      const values = value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      (key === TOOL_TRAILER ? tools : ids).push(...values);
    }
  const body = isTrailers ? paragraphs.slice(0, -1) : paragraphs;
  const backlog = subject.startsWith(PREFIX) && tools.length > 0;
  const blocks = backlog && tools.length === 1 ? [[subject.slice(PREFIX.length), ...body].join("\n")] : body;
  return { subject, backlog, tools: backlog ? tools : [], ids: backlog ? unique(ids) : [], blocks };
}

/** Whether a commit of this MESSAGE is the backlog tool's own: of an item it writes of, never of its work. */
export const isBacklogMessage = (message: string): boolean => parseMessage(message).backlog;

/** Whether SUBJECT reads as one of them: all there is to go by where the commit itself can't be read. */
export const isBacklogSubject = (subject: string): boolean => subject.startsWith(PREFIX);

/**
 * The message of HEAD with one more write folded in: the subject lists every
 * id (and the commands), the body keeps each write's lines.
 */
export function amendedMessage(headRaw: string, w: Write): string {
  const prev = parseMessage(headRaw);
  const tools = [...prev.tools, w.tool];
  const ids = unique([...prev.ids, ...w.ids]);
  const commands = unique(tools).join(", ");
  const blocks = [...prev.blocks, [w.text, ...w.lines].join("\n")];
  return [
    subjectOf(ids.length ? `${idList(ids)}: ${commands}` : commands),
    blocks.join("\n\n"),
    trailers(tools, ids).join("\n"),
  ].join("\n\n");
}
