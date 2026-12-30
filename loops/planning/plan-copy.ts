// The pulled copy: a store topic's plan files (plan-home.ts) as files in a worktree, so a
// session edits them as it edits a repo plan, and saves them back in one store commit.
//
// `pull` writes the store's copies into `<dir>/<paths.plans>/<topic>-<kind>.md`, adds those
// paths to the repo's `info/exclude` (once), and records the base: one line per kind,
// `<kind> <store blob or ->`, in the worktree's git dir (`risa-plans/<topic>.base`). A line may
// add a third field, the blob of the same text as Prettier formats it (`reformat`, which
// the check runs: loops/check-plan-format.mjs, RISA-1343): a copy that is either is
// saved. A local copy that differs from its base and from the store's current copy is
// unsaved (one equal to the store's copy is saved whatever its base, RISA-1371): `pull`
// refuses over it, `status` names it, `save` writes it (one store commit, through the
// plan's home), refusing a file whose store copy is no longer its base (it would write
// over a newer copy: `status` and the refusal name `plans pull`), and records the new bases. A blob is git's id of the
// text (sha1 of `blob <length>\0<text>`), so no git runs in the store here.
//
// `pull --new` (`fresh`) starts a new store topic: one the store, the trunk and the
// worktree's HEAD all lack gets an all-"-" base and the excludes. A recorded base makes the
// worktree a store copy whatever the plan's home says, so `save` writes from it (the first
// save creates the store's files) and `status` reads it before the store holds anything.
// A store the plan's home can't read throws (a StoreError naming it): no "nothing to pull",
// and no new store topic started for one the store may already hold. A plain `pull` of a
// topic in neither the store nor the repo exits 1 naming `--new` (no "nothing to pull":
// there is no plan in the repo), and `status` of a new store topic with no files yet (an
// all-"-" base, no local copy) says so and names the first save, never `saved` (RISA-1643).
// A new standing fixes
// topic (`fixes-*`, no planning phase) gets its plan seeded with fixesPlan's skeleton, an
// unsaved copy that `save` writes (commands/new.sh saves a prd worktree's at once; RISA-1233).
//
// `pull --keep` adopts the worktree's copies as edits over the store's: it records the
// store's blobs as the base, as a pull does, but leaves a local copy that differs from
// the store's in place (an unsaved edit, which `save` then writes) and writes the store's
// copy only where the worktree has none. It is how a worktree holding newer copies than
// the store's (a branch that tracked them before they moved; prd.sh's sync) saves them.
//
// The fallback for a copy reformatted outside the check (a hand-run Prettier, an older
// release's check), so with no formatted blob recorded: one that differs from its base or
// the store's copy only in formatting (the same through the worktree's Prettier) is no edit
// (RISA-1348): `status` says saved, `save` has nothing to write, `rm` goes on.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { checkoutRoot, planningStore } from "../config/config.ts";
import { PLAN_KINDS, planFile, planHome, planPath, planText, writePlans } from "./plan-home.ts";
import { storeFor } from "../store/private-store-write.ts";
import { withLock } from "../shared/lock.ts";
import type { PlanKind } from "./plan-home.ts";

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;
type Opts = { env?: Env; log?: (line: string) => void };
type SaveOpts = Opts & { drop?: boolean };
type PullOpts = Opts & { fresh?: boolean; keep?: boolean; fetch?: boolean };
/** What a command prints, and its exit code. */
type Result = { code: number; lines: string[] };
type Base = Record<string, string>;
type Texts = Record<string, string | null>;

/** A command on a plan's copy refused: its message is the line to print. */
export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanError";
  }
}

/** git's blob id of TEXT. */
const blob = (text: string): string => {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body]))
    .digest("hex");
};
/** The longest a git call here may take: each is a local read, and a session's own end waits on it. */
const GIT_LIMIT_MS = 30_000;
const git = (dir: string, args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GIT_LIMIT_MS,
  }).trim();
const fileName = (topic: string, kind: PlanKind): string => `${topic}-${kind}.md`;
/**
 * TEXT's Markdown headings outside code fences, each its words alone (no level: a trim nests
 * a moved one deeper), a `Slice <n>` or `Part <n>` one as just that (its title may change).
 */
export function headings(text: string | null): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of (text ?? "").split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (f) {
      const mark = f[1] as string;
      // A fence closes on its own character, at least as long, with nothing after it (CommonMark).
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && !(f[2] as string).trim()) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const h = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t#]*$/.exec(line);
    if (!h?.[1]) continue;
    const words = h[1].replace(/\s+/g, " ");
    // A slice is its number: a replan may rename it, and a renamed slice is no lost one.
    out.push(/^(?:Slice|Part) \d+\b/i.exec(words)?.[0] ?? words);
  }
  return out;
}

/**
 * The headings of the store's copies (BEFORE) that the files after the save (AFTER) hold
 * nowhere, each with its file: a section a save would lose. A heading moved between the
 * topic's files (a trim's slice into the history) is kept (RISA-4306).
 */
export function droppedHeadings(
  topic: string,
  before: Partial<Record<PlanKind, string | null>>,
  after: Partial<Record<PlanKind, string | null>>,
): string[] {
  const kept = new Set(PLAN_KINDS.flatMap((kind) => headings(after[kind] ?? null)));
  return PLAN_KINDS.flatMap((kind) =>
    headings(before[kind] ?? null)
      .filter((h) => !kept.has(h))
      .map((h) => `${fileName(topic, kind)}: ${h}`),
  );
}

/** The refusal of a save that would drop sections (droppedHeadings), naming them and the way past. */
const dropAdvice = (topic: string, dropped: string[]): string =>
  `${topic}'s save would drop ${dropped.length === 1 ? "a section" : `${dropped.length} sections`} the store's copy has, in none of its files after the save (${dropped.join("; ")}): restore them from plans show ${topic} <kind>, or rerun plans save ${topic} --drop if they are meant to go`;

/** The worktree's copy of the KIND file. */
export const localPath = (config: Config, dir: string, topic: string, kind: PlanKind): string =>
  join(dir, planFile(config, topic, kind));
const readLocal = (path: string): string | null => (existsSync(path) ? readFileSync(path, "utf8") : null);
const basePath = (dir: string, topic: string): string =>
  resolve(dir, git(dir, ["rev-parse", "--git-path", `risa-plans/${topic}.base`]));

/** The recorded base, kind to blob ("-": none), and `<kind>+` to the formatted copy's blob; null when the worktree never pulled the topic. */
function readBase(dir: string, topic: string): Base | null {
  const path = basePath(dir, topic);
  if (!existsSync(path)) return null;
  const base: Base = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const [kind, id, formatted] = line.trim().split(/\s+/);
    if (kind && id) base[kind] = id;
    if (kind && formatted) base[`${kind}+`] = formatted;
  }
  return base;
}
function writeBase(dir: string, topic: string, base: Base): void {
  const path = basePath(dir, topic);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    PLAN_KINDS.map(
      (kind) => `${kind} ${base[kind] ?? "-"}${base[`${kind}+`] ? ` ${base[`${kind}+`]}` : ""}\n`,
    ).join(""),
  );
}

/**
 * FN, a look at DIR's copies of TOPIC and the write that rests on it, with no other command's between: each that writes
 * a copy goes through here (a pull, the format, the trim, the lander, a sync). A session's own edit takes no lock. DIR:
 * the worktree, or a folder in it. A holder that runs yet, however slow, keeps the lock: the next gives up, having
 * written nothing.
 */
export function withCopies<T>(dir: string, topic: string, fn: () => T): T {
  // In no checkout no copy is pulled, so there is no other command to wait for. In one, a git that fails throws.
  if (!checkoutRoot(dir)) return fn();
  const base = basePath(dir, topic);
  mkdirSync(dirname(base), { recursive: true });
  // Longer than a holder that died keeps it.
  return withLock(`${base}.lock`, fn, { waitMs: 35_000, what: `${topic}'s plan copy`, Error: PlanError });
}

/** Adds the topic's paths to the repo's info/exclude, each once (no store read). CONFIG is a valid config, DIR the worktree. */
export function exclude(config: Config, dir: string, topic: string): void {
  const path = join(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"])), "info", "exclude");
  const have = new Set((readLocal(path) ?? "").split("\n"));
  const lines = PLAN_KINDS.map((kind) => `/${planFile(config, topic, kind)}`).filter((l) => !have.has(l));
  if (!lines.length) return;
  mkdirSync(dirname(path), { recursive: true });
  const text = readLocal(path) ?? "";
  appendFileSync(path, `${text && !text.endsWith("\n") ? "\n" : ""}${lines.join("\n")}\n`);
}

/** Prettier's CLI (the worktree's install, else Risa's own), or null when neither has it. DIR is the worktree. */
function prettierBin(dir: string): string | null {
  for (const from of [join(dir, "package.json"), import.meta.url]) {
    try {
      return createRequire(from).resolve("prettier/bin/prettier.cjs");
    } catch {
      /* not there: try the next */
    }
  }
  return null;
}

/**
 * TEXT as Prettier writes it at PATH (its config and ignores), or null when it can't run. The
 * card gate formats an ask's card with it to compare like with like (RISA-3160).
 */
export function formatted(dir: string, path: string, text: string, timeout?: number): string | null {
  const bin = prettierBin(dir);
  if (!bin) return null;
  try {
    return execFileSync(process.execPath, [bin, "--stdin-filepath", path], {
      cwd: dir,
      input: text,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
      timeout,
    });
  } catch {
    return null;
  }
}

/** One Prettier run of formatOnly's may take this long; past it the copy counts as an edit. */
const FORMAT_TIMEOUT_MS = 30_000;

/**
 * TEXT's words: what formatting never changes. Its letters and digits, lower-cased, without
 * the ordered lists' numbers (Prettier renumbers them). Two texts whose words differ aren't
 * the same once formatted, which needs no Prettier to tell: a run takes 16 s on a 580 KB plan
 * under load, and a save made three per file (RISA-4556).
 */
const words = (text: string): string =>
  text
    .replace(/^(?:[ \t]|>|[-*+][ \t])*\d+[.)](?=\s|$)/gm, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();

/**
 * The store's current KIND text (TEXTS when the caller has them), null when the store
 * has none, undefined when it can't be read (no planning store, an unreachable one).
 */
function storeTip(
  config: Config,
  topic: string,
  kind: PlanKind,
  { env, fetch, texts }: { env?: Env; fetch?: boolean; texts?: Texts },
): string | null | undefined {
  if (texts && kind in texts) return texts[kind] as string | null;
  const planning = planningStore(config);
  if (!planning) return undefined;
  try {
    const store = storeFor(planning.repo, { env });
    return store.read(planPath(config, topic, kind) as string, { fetch });
  } catch {
    return undefined;
  }
}

/**
 * Whether the local copy at PATH (TEXT) differs from its base, or from the store's copy
 * (TIP), only in formatting: the same once both are through Prettier, as a slice's format
 * step leaves a copy it rewrote (RISA-1348). The base's text is its blob in the store's
 * clone. Anything unreadable, or no Prettier, is no match: the copy stays an edit.
 */
function formatOnly(
  config: Config,
  dir: string,
  kind: PlanKind,
  path: string,
  text: string,
  base: Base,
  tip: string | null | undefined,
  env: Env | undefined,
): boolean {
  const planning = planningStore(config);
  if (!planning) return false;
  const others: string[] = [];
  try {
    const store = storeFor(planning.repo, { env });
    const id = base[kind];
    if (id && id !== "-") {
      try {
        others.push(
          execFileSync("git", ["-C", store.dir, "cat-file", "blob", id], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            maxBuffer: 64 * 1024 * 1024,
            timeout: GIT_LIMIT_MS,
          }),
        );
      } catch {
        /* not in the clone: the store's copy alone */
      }
    }
  } catch {
    return false;
  }
  if (tip != null && !others.includes(tip)) others.push(tip);
  const own = words(text);
  const alike = others.filter((other) => words(other) === own);
  if (!alike.length) return false;
  const mine = formatted(dir, path, text, FORMAT_TIMEOUT_MS);
  return mine !== null && alike.some((other) => formatted(dir, path, other, FORMAT_TIMEOUT_MS) === mine);
}

/**
 * The kinds whose local copy is an edit, each with whether its base is behind the store's
 * current copy (`behind`: save would write over a newer copy, so it refuses). A copy is an
 * edit when it differs from its base and from the store's current copy (a copy taken byte
 * for byte from `plans show` is saved, whatever its base: RISA-1371), less those that
 * differ from either only in formatting (formatOnly). A missing copy is no change.
 */
function edits(
  config: Config,
  dir: string,
  topic: string,
  { env = process.env, fetch = true, texts }: { env?: Env; fetch?: boolean; texts?: Texts } = {},
): { kind: PlanKind; behind: boolean }[] {
  const base = readBase(dir, topic) ?? {};
  const out: { kind: PlanKind; behind: boolean }[] = [];
  for (const kind of PLAN_KINDS) {
    const path = localPath(config, dir, topic, kind);
    const text = readLocal(path);
    if (text === null) continue;
    const id = blob(text);
    // The check's own reformat records its blob (RISA-1343); Prettier's comparison is the fallback.
    if (id === (base[kind] ?? "-") || id === base[`${kind}+`]) continue;
    const tip = storeTip(config, topic, kind, { env, fetch, texts });
    if (tip != null && tip === text) continue;
    if (formatOnly(config, dir, kind, path, text, base, tip, env)) continue;
    const behind = tip !== undefined && (tip === null ? "-" : blob(tip)) !== (base[kind] ?? "-");
    out.push({ kind, behind });
  }
  return out;
}

/** The kinds whose local copy is an edit (edits). */
const unsaved = (
  config: Config,
  dir: string,
  topic: string,
  opts?: Parameters<typeof edits>[3],
): PlanKind[] => edits(config, dir, topic, opts).map((e) => e.kind);

/** The refusal of a save over a store copy newer than the pull's, naming the safe step. */
const behindAdvice = (topic: string, files: string): string =>
  `the store's ${files} changed since this copy's pull, and a save would write over it: move your copy aside, plans pull ${topic}, and redo your edits on the store's copy`;

/**
 * Writes TEXT, the KIND copy as Prettier formats it, over the worktree's copy; a copy
 * that was saved stays saved (its base records TEXT's blob beside the store's), so the
 * format makes no unsaved edit (RISA-1348). An unsaved copy stays unsaved. CONFIG has
 * paths.plans, DIR is the worktree. False, nothing written: the copy is no longer BEFORE, the
 * text that was formatted (a pull brought another meanwhile, RISA-5744).
 */
export function reformat(
  config: Config,
  dir: string,
  topic: string,
  kind: PlanKind,
  { before, text }: { before: string; text: string },
): boolean {
  const path = localPath(config, dir, topic, kind);
  return withCopies(dir, topic, () => {
    if (readLocal(path) !== before) return false;
    writeFileSync(path, text);
    const base = readBase(dir, topic);
    if (!base) return true;
    const was = blob(before);
    if (was !== (base[kind] ?? "-") && was !== base[`${kind}+`]) return true;
    if (blob(text) === base[kind]) delete base[`${kind}+`];
    else base[`${kind}+`] = blob(text);
    writeBase(dir, topic, base);
    return true;
  });
}

/** Whether REF in DIR holds the topic's PRD or plan under paths.plans. */
const holds = (config: Config, dir: string, ref: string, topic: string): boolean =>
  (["prd", "plan"] as const).some((kind) => {
    try {
      git(dir, ["cat-file", "-e", `${ref}:${planFile(config, topic, kind)}`]);
      return true;
    } catch {
      return false;
    }
  });

/** Whether the trunk (origin/<trunk>, else <trunk>, in the main checkout) or DIR's HEAD holds the topic's PRD or plan. */
function inRepo(config: Config, dir: string, topic: string): boolean {
  const main = dirname(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"])));
  const trunk = config.branches.trunk;
  const ref = [`origin/${trunk}`, trunk].find((r) => {
    try {
      git(main, ["rev-parse", "--verify", "--quiet", `${r}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  });
  return (ref !== undefined && holds(config, main, ref, topic)) || holds(config, dir, "HEAD", topic);
}

/** Refuses when a local copy of the topic differs from its base (TEXTS: what the pull writes). */
function refuseUnsaved(config: Config, dir: string, topic: string, texts: Texts, env: Env | undefined): void {
  // A copy the same as the store's is no edit, pulled or not.
  const local = unsaved(config, dir, topic, { env, texts }).filter(
    (kind) => readLocal(localPath(config, dir, topic, kind)) !== texts[kind],
  );
  if (local.length)
    throw new PlanError(
      `${topic}'s ${local.map((k) => fileName(topic, k)).join(", ")} ${local.length === 1 ? "differs" : "differ"} from the pull: save it (plans save ${topic}) or remove it first`,
    );
}

/** The topic's three store texts, read once (fetching). */
function storeTexts(
  config: Config,
  topic: string,
  env: Env | undefined,
  { strict = false }: { strict?: boolean } = {},
): Texts {
  const planning = planningStore(config) as { repo: string };
  const store = storeFor(planning.repo, { env });
  const file = (kind: (typeof PLAN_KINDS)[number]) => planPath(config, topic, kind) as string;
  // One tip for the three: a save fetched between two reads would pair an old PRD with a new plan.
  const read = store.readMany(PLAN_KINDS.map(file), { fetch: false, strict });
  return Object.fromEntries(PLAN_KINDS.map((kind) => [kind, read[file(kind)] ?? null])) as Texts;
}

/**
 * The columns of a standing fixes topic's slice table: the skeleton's, which the trim
 * (loops/planning/status-trim.ts) puts back once a builder's parts have left the table.
 */
export function fixesColumns(config: Config, topic: string): string[] {
  const merge = `Merge into \`${config.branches?.prefixes?.prd ?? "prd/"}${topic}\``;
  return ["Slice", "Wave", "Item", "Model", "State", merge];
}

/**
 * A standing fixes topic's plan skeleton (the one place it is written): its title, a
 * _Status_ with _From the user_, the landing mode and an empty slice table (header and
 * separator), and _How to run this plan_. CONFIG is a valid config.
 */
export function fixesPlan(config: Config, topic: string): string {
  const cols = fixesColumns(config, topic);
  const save = planningStore(config)
    ? `- **Save the plan before a slice:** a slice reads the saved plan (\`plans save ${topic}\`).`
    : "- **Commit the plan before a slice:** a slice reads the committed plan.";
  return `# Plan: ${topic}

> A standing fix topic: no PRD, this plan is the whole spec. One slice per backlog item, appended at each wave boundary.

## Status

**From the user:** (none yet)

**Landing mode:** not set yet: ask before the first landing, and record it here.

| ${cols.join(" | ")} |
| ${cols.map((c) => "-".repeat(c.length)).join(" | ")} |

## How to run this plan

- **Slices:** one per triaged backlog item, appended after the last slice at each wave boundary, numbered on from \`status-trim ${topic} --next\`.
- **Gate:** each slice's check before its hand-off; the wave's check on the merged tip at landing.
- **Hot files:** a fix touching a running topic's hot files waits for a later wave.
${save}
`;
}

/** Whether TEXT is TOPIC's plan skeleton, unedited. */
const isSkeleton = (config: Config, topic: string, text: string): boolean =>
  topic.startsWith("fixes-") && text === fixesPlan(config, topic);

/**
 * The line `pull` and `status` both print for a topic in neither the store nor the repo
 * (RISA-1643, RISA-2355): one text, so the two name the same next step.
 */
const noPlan = (topic: string): string =>
  `no plan for ${topic} in the store or the repo: plans pull ${topic} --new starts a store topic`;

/**
 * The store's copies of a store topic's files into DIR's paths.plans, excluded from git,
 * with their bases recorded. Refuses over a local copy that differs from its base. With
 * FRESH and `inbox.planning`, a topic in neither the store nor the repo (the trunk, the
 * worktree's HEAD) becomes a new store topic: an all-"-" base and the excludes. Without
 * `inbox.planning` a fixes topic with no plan gets the skeleton too, for the branch to commit. With
 * KEEP, a local copy that differs from the store's stays, as an unsaved edit over it.
 * FETCH false reads the clone's last fetched copy (a slice start that has just fetched it).
 * CONFIG is a valid config, DIR the worktree.
 */
export function pull(
  config: Config,
  topic: string,
  dir: string,
  { env = process.env, fresh = false, keep = false, fetch = true }: PullOpts = {},
): Result {
  if (planHome(config, topic, { env, fetch }) === "repo") {
    const path = localPath(config, dir, topic, "plan");
    const seed = () => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, fixesPlan(config, topic));
    };
    if (!planningStore(config) && fresh && topic.startsWith("fixes-") && !inRepo(config, dir, topic)) {
      if (readLocal(path) === null) seed();
      return { code: 0, lines: [`new repo topic: ${topic} (a fixes plan skeleton, to commit)`] };
    }
    if (!planningStore(config) || inRepo(config, dir, topic))
      return { code: 0, lines: [`nothing to pull: ${topic}'s plan is in the repo`] };
    // In neither the store nor the repo: no plan anywhere, so not a pull (RISA-1643).
    if (!fresh) return { code: 1, lines: [noPlan(topic)] };
    refuseUnsaved(config, dir, topic, { prd: null, plan: null, history: null }, env);
    exclude(config, dir, topic);
    writeBase(dir, topic, {});
    if (!topic.startsWith("fixes-")) return { code: 0, lines: [`new store topic: ${topic}`] };
    seed();
    return {
      code: 0,
      lines: [`new store topic: ${topic} (a fixes plan skeleton, unsaved: plans save ${topic})`],
    };
  }
  const texts = storeTexts(config, topic, env);
  return keep
    ? withCopies(dir, topic, () => writeTexts(config, dir, topic, texts, true))
    : bringUp(config, dir, topic, texts, env);
}

/** How often a pull looks again at copies that changed as it looked. */
const PULL_TRIES = 3;

/** DIR's copies made TEXTS, the store's; refuses over an unsaved one. One written since that look (the check's format) is looked at again. */
function bringUp(config: Config, dir: string, topic: string, texts: Texts, env: Env | undefined): Result {
  const copies = () => PLAN_KINDS.map((kind) => readLocal(localPath(config, dir, topic, kind)));
  for (let left = PULL_TRIES; left; left--) {
    const seen = copies();
    refuseUnsaved(config, dir, topic, texts, env);
    const went = withCopies(dir, topic, () =>
      copies().every((text, i) => text === seen[i]) ? writeTexts(config, dir, topic, texts) : null,
    );
    if (went) return went;
  }
  throw new PlanError(`${topic}'s copies in ${dir} kept changing as they were pulled: pull them again`);
}

/** TEXTS, the store's, as DIR's copies with their bases; with KEEP, a local copy that differs stays. */
function writeTexts(config: Config, dir: string, topic: string, texts: Texts, keep = false): Result {
  const base: Base = {};
  const pulled: string[] = [];
  const kept: string[] = [];
  for (const kind of PLAN_KINDS) {
    const path = localPath(config, dir, topic, kind);
    const text = texts[kind];
    const mine = keep ? readLocal(path) : null;
    if (mine !== null && mine !== text) {
      base[kind] = text === null ? "-" : blob(text);
      kept.push(fileName(topic, kind));
      continue;
    }
    if (text === null) {
      rmSync(path, { force: true });
      base[kind] = "-";
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    base[kind] = blob(text);
    pulled.push(fileName(topic, kind));
  }
  exclude(config, dir, topic);
  writeBase(dir, topic, base);
  const into = join(dir, config.paths.plans);
  return {
    code: 0,
    lines: [
      `pulled ${pulled.join(", ") || "nothing"} into ${into}`,
      ...(kept.length ? [`kept ${kept.join(", ")} as unsaved edits (plans save ${topic})`] : []),
    ],
  };
}

/**
 * The store's plan of TOPIC as it is now, null where only its PRD is there, and `take`, which brings DIR's copy up to
 * the very files it was read with (a save beside it changes neither). Null: TOPIC's plan is the repo's. A worktree
 * whose first pull failed is one of a store topic too. Refuses and throws as pull does, `take` over unsaved edits; and
 * on a store that can't be fetched now: the last fetched copy may lack what another machine saved since, the topic
 * itself too.
 */
export function storedPlan(
  config: Config,
  topic: string,
  dir: string,
  { env = process.env }: Opts = {},
): { plan: string | null; take: () => void } | null {
  const planning = planningStore(config);
  const pulled = readBase(dir, topic);
  if (!planning && !pulled) return null;
  if (planning && !storeFor(planning.repo, { env }).renew())
    throw new PlanError("the store can't be fetched now, so what was saved last isn't known");
  if (planHome(config, topic, { env, fetch: false }) === "repo") {
    // A copy in DIR that neither home holds: a pull cut off before its base, its topic gone from the store since.
    const copy = readLocal(localPath(config, dir, topic, "plan")) !== null;
    if ((pulled || copy) && !(planning && inRepo(config, dir, topic))) throw new PlanError(noPlan(topic));
    return null;
  }
  const texts = storeTexts(config, topic, env, { strict: true });
  return {
    plan: texts.plan ?? null,
    take() {
      bringUp(config, dir, topic, texts, env);
    },
  };
}

/**
 * The local files that differ from their base, as one store commit; refuses when the
 * store's copy of one is no longer its base, or when a heading of the store's copies is in
 * none of the files after the save (a dropped section; DROP lets it go: RISA-4306). Records
 * the new bases. CONFIG is a valid config, DIR the worktree, MESSAGE the commit message.
 */
export function save(
  config: Config,
  topic: string,
  dir: string,
  message: string | undefined,
  { env = process.env, log, drop = false }: SaveOpts = {},
): Result {
  const base = readBase(dir, topic);
  if (!base && planHome(config, topic, { env }) === "repo")
    throw new PlanError(`${topic}'s plan is in the repo: commit it there`);
  if (!base) throw new PlanError(`this worktree hasn't pulled ${topic}: plans pull ${topic} first`);
  const found = edits(config, dir, topic, { env });
  if (!found.length) return { code: 0, lines: [`nothing to save: ${topic}'s plan is saved`] };
  // A copy whose base is behind the store's current copy would write over a newer one (RISA-1371).
  const behind = found.filter((e) => e.behind).map((e) => fileName(topic, e.kind));
  if (behind.length) throw new PlanError(behindAdvice(topic, behind.join(", ")));
  const changed = found.map((e) => e.kind);
  const texts: Partial<Record<PlanKind, string>> = {};
  for (const kind of changed) texts[kind] = readLocal(localPath(config, dir, topic, kind)) as string;
  const files = changed.map((k) => fileName(topic, k)).join(", ");
  const sha = writePlans(
    config,
    topic,
    (tip) => {
      for (const kind of changed) {
        const now = tip[kind];
        if ((now === null ? "-" : blob(now)) !== base[kind])
          throw new PlanError(behindAdvice(topic, fileName(topic, kind)));
      }
      // A copy cut short (a session's edit that lost the plan's tail) fails loudly, never saved (RISA-4306).
      const dropped = drop ? [] : droppedHeadings(topic, tip, { ...tip, ...texts });
      if (dropped.length) throw new PlanError(dropAdvice(topic, dropped));
      return texts;
    },
    message || `docs(${topic}): save ${files}`,
    { env, ...(log ? { log } : {}) },
  );
  for (const kind of changed) {
    base[kind] = blob(texts[kind] as string);
    delete base[`${kind}+`];
  }
  writeBase(dir, topic, base);
  const planning = planningStore(config) as { repo: string };
  return { code: 0, lines: [`saved ${files} to ${planning.repo}${sha ? ` as ${sha.slice(0, 7)}` : ""}`] };
}

/**
 * `saved`, `unsaved: <kinds>` (exit 1), `in the repo` (no recorded base, a repo topic),
 * pull's `no plan for …` (exit 1: no base, in neither the store nor the repo) or
 * `new store topic, no files yet: …` (an all-"-" base, nothing in the store, and no local copy but a
 * fixes topic's plan skeleton as `pull --new` wrote it, which holds nobody's work: RISA-4636).
 * An unsaved copy whose base is behind the store's current copy adds a second line, the
 * safe step (save refuses it: behindAdvice), which `rm` prints. CONFIG is a valid config,
 * DIR the worktree.
 */
export function status(
  config: Config,
  topic: string,
  dir: string,
  { env = process.env, fetch = true }: Opts & { fetch?: boolean } = {},
): Result {
  const base = readBase(dir, topic);
  if (!base && planHome(config, topic, { env, fetch }) === "repo") {
    if (!planningStore(config) || inRepo(config, dir, topic)) return { code: 0, lines: ["in the repo"] };
    // In neither the store nor the repo: pull's test and line, so the two agree (RISA-2355).
    return { code: 1, lines: [noPlan(topic)] };
  }
  // A new store topic (`pull --new`) with nothing written yet: no file anywhere, so not saved (RISA-1643).
  if (
    base &&
    PLAN_KINDS.every((kind) => (base[kind] ?? "-") === "-" && !base[`${kind}+`]) &&
    PLAN_KINDS.every((kind) => {
      const text = readLocal(localPath(config, dir, topic, kind));
      return text === null || (kind === "plan" && isSkeleton(config, topic, text));
    }) &&
    planHome(config, topic, { env, fetch }) === "repo"
  )
    return {
      code: 0,
      lines: [`new store topic, no files yet: write ${topic}-plan.md, then plans save ${topic}`],
    };
  const found = edits(config, dir, topic, { env, fetch });
  if (!found.length) return { code: 0, lines: ["saved"] };
  const behind = found.filter((e) => e.behind).map((e) => fileName(topic, e.kind));
  return {
    code: 1,
    lines: [
      `unsaved: ${found.map((e) => e.kind).join(", ")}`,
      ...(behind.length ? [behindAdvice(topic, behind.join(", "))] : []),
    ],
  };
}

/**
 * Where `status`'s output TEXT puts the plan: "store" (`saved`, `unsaved: …`, `new store topic,
 * no files yet: …`: `plans save` saves it), "repo" (`in the repo` or the no-plan line: a commit
 * saves it) or null (anything else, a failed status among them: no save may guess; the lander's
 * saves, RISA-3911).
 */
export function planAnswer(text: string): "store" | "repo" | null {
  const [first] = `${text ?? ""}`.trim().split("\n");
  if (first === "saved" || first.startsWith("unsaved:") || first.startsWith("new store topic, no files yet"))
    return "store";
  if (first === "in the repo" || /^no plan for \S+ in the store or the repo:/.test(first)) return "repo";
  return null;
}

/**
 * The topic's KIND text (planText at REF), exit 1 when missing. CONFIG is a valid config,
 * MAIN the project's main checkout.
 */
export function show(
  config: Config,
  main: string,
  topic: string,
  kind: string,
  { ref, env = process.env }: { ref?: string; env?: Env } = {},
): Result & { text: string | null } {
  if (!(PLAN_KINDS as readonly string[]).includes(kind))
    throw new PlanError(`"${kind ?? ""}" isn't a plan kind (${PLAN_KINDS.join(", ")})`);
  const text = planText(config, main, topic, kind as PlanKind, {
    env,
    ...(ref ? { ref } : {}),
  });
  return text === null
    ? { code: 1, lines: [`no ${fileName(topic, kind as PlanKind)}`], text }
    : { code: 0, lines: [], text };
}
