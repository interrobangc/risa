// What the skeptic's command (skeptic-front.ts) tells review: a topic's plan, its PRD and card, a hotfix's
// aim, the slices merged and which were rerun, the backlog items' texts and the running topics' hot files.
// Each is read where the command runs. What can't be read and may not be guessed throws a SkepticError.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ItemText,
  type ListedSlices,
  SkepticError,
  type briefParts,
  cardGoals,
  codeBriefStart,
  codePart,
  codeParts,
  codeSlices,
  gitOut,
  namedSkepticDir,
  type Speaker,
  trunkRef,
} from "../review/door.ts";
import { mergedSlices } from "../shared/slice-subjects.ts";
import { checkoutRoot, loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { hotfixOf, hotfixRecord, LANDING_BRANCH, landingOfRef } from "../landing/door.ts";
import { planFile, planText, readCard } from "../planning/door.ts";
import { countsAs, DocError, roleDoc } from "../roles/door.ts";
import { LEDGER_FILE, type Ledger, parseLedger } from "../scheduling/door.ts";
import { readRecord, sessionsDirFor } from "../sessions/door.ts";
import { readTableFiles } from "../testing/door.ts";
import { runningTopics } from "./card-facts.ts";
import { itemTexts } from "./item-texts.ts";

type Config = Record<string, any>;
/** What a code brief is told (briefParts' `code`). */
type CodeInput = NonNullable<Parameters<typeof briefParts>[1]["code"]>;

const BUILDER = join(import.meta.dirname, "../planning/builder-topic.ts");
const REDO = join(import.meta.dirname, "../build/redo-log.ts");

const refuse = (why: string): never => {
  throw new SkepticError(why);
};

/** The records' folder the front door named. */
export const recordsDir = (): string =>
  namedSkepticDir() ?? refuse(`RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);

/** The checkout this runs in: where a code record's tip is read. */
export const repoHere = (): string => checkoutRoot(process.cwd()) ?? process.cwd();

/** What this project's own record of the session this runs in says of it, never its name; null: it has none here. */
export function speaker(): Speaker {
  const name = process.env.RISA_SESSION_NAME?.trim();
  if (!name) return null;
  const own = readRecord(sessionsDirFor(mainOf(repoHere(), name), process.env), name);
  if (!own?.kind) return null;
  return { coordinator: countsAs(own.kind).project === "coordinator" };
}

type Order = Pick<Ledger["prefs"][number], "id" | "scope" | "droppedAt" | "pastRounds">;

/** Why ORDER, the ledger's entry ID, is no standing order of the user's for PROJECT now; null: it is one. */
export function standingRefusal(order: Order | undefined, id: string, project: string): string | null {
  if (!order) return `no order ${id} in the ledger (${toolCmd.prd} fleet prefs)`;
  const { scope, droppedAt } = order;
  if (droppedAt) return `the order ${id} was dropped at ${droppedAt}`;
  return scope !== "all" && scope !== project ? `the order ${id} is ${scope}'s, not ${project}'s` : null;
}

/** Why ORDER, the ledger's entry ID, is none that work of PROJECT's past its review rounds may land on now; null: it is one. */
export function orderRefusal(order: Order | undefined, id: string, project: string): string | null {
  const why = standingRefusal(order, id, project);
  if (why) return why;
  // Its words are the user's own, so what it allows is what whoever recorded it marked (RISA-5766).
  return order?.pastRounds === true
    ? null
    : `the entry ${id} isn't marked as an order for landings past the review rounds: where its words are one, the backlog or coordinator session marks it (${toolCmd.prd} fleet prefer past-rounds ${id})`;
}

/**
 * RULE's refusal of ID for PROJECT (this one by default) in the ledger as the store of the checkout AT (this one by
 * default) has it now; an older copy says nothing of an order dropped since.
 */
export async function orderRefused(
  id: string,
  { rule, project, at }: { rule: typeof orderRefusal; project?: string | null; at?: string },
): Promise<string | null> {
  try {
    // Loaded here: it brings the backlog, which the gate every start runs does without.
    const { recordsStore } = await import("./fleet-args.ts");
    const { store } = recordsStore(at ?? repoHere(), process.env);
    if (!store.renew()) return `the user's order ${id} can't be read: the store can't be fetched now`;
    const { prefs } = parseLedger(store.read(LEDGER_FILE, { fetch: false, strict: true }));
    return rule(
      prefs.find((p) => p.id === id),
      id,
      project ?? storeNameOf(loadConfig().config),
    );
  } catch (e) {
    return `the user's order ${id} can't be read: ${(e as Error).message}`;
  }
}

/** REPO's main checkout. */
const mainOf = (repo: string, topic: string): string =>
  (gitOut(repo, "worktree", "list", "--porcelain") ?? "").match(/^worktree (.+)$/m)?.[1] ??
  refuse(`can't find the main checkout of ${repo} for ${topic}`);

/** A topic's plan or PRD text from its home (the store, else the main checkout at REF, HEAD by default), or null. */
export function planOf(topic: string, kind: "plan" | "prd", ref?: string): string | null {
  try {
    return planText(loadConfig().config, mainOf(repoHere(), topic), topic, kind, ref ? { ref } : {}) || null;
  } catch (e) {
    // No checkout to read from is the command's fault to stop on, not a plan that isn't there.
    if (e instanceof SkepticError) throw e;
    console.error(`${toolCmd.prd}: can't read ${topic}'s ${kind}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * TOPIC's PRD: the copy in the worktree this runs in (a repo topic's PRD is only there and on its
 * plan branch, card-gate), else its home's; null with none.
 */
export function prdOf(topic: string, config: Config): string | null {
  const file = join(repoHere(), planFile(config, topic, "prd"));
  return existsSync(file) ? readFileSync(file, "utf8") : planOf(topic, "prd");
}

/** Whether TOPIC is the hotfix whose branch is checked out here: its review has no plan. */
export const isHotfix = (topic: string, config: Config): boolean => {
  const here = gitOut(repoHere(), "branch", "--show-current")?.trim() ?? "";
  // A landing's own worktree is on a branch of its own, named for the hotfix's; a copy of it is on none.
  const branch = here ? (landingOfRef(here) ?? here) : process.env[LANDING_BRANCH];
  return hotfixOf(branch, config)?.topic === topic;
};

/** Whether TOPIC is a builder's: builder-topic.ts, a child, so `gate` and the rest load no backlog module. */
export function isBuilder(topic: string): boolean {
  const r = spawnSync(process.execPath, [BUILDER, topic, mainOf(repoHere(), topic)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (r.status !== 0) refuse(`builder-topic.ts ${topic}: ${r.error?.message || `exit ${r.status}`}`);
  return r.stdout.trim() === "true";
}

/** The goals a code review answers: those of the card in PRD, for a PLAN in parts alone. */
const codeGoals = (plan: string | null, prd: string | null): string[] =>
  codeParts(plan) && prd ? cardGoals(readCard(prd)?.text ?? "") : [];

/** The goals TOPIC's code brief at TIP lists. */
export function goalsAt(topic: string, tip: string): string[] {
  const { config } = loadConfig();
  if (isHotfix(topic, config)) return [];
  const plan = planOf(topic, "plan", tip);
  return codeParts(plan) ? codeGoals(plan, prdOf(topic, config)) : [];
}

/**
 * TOPIC's slices merged in base..tip, by the merges' subjects: those a code brief inlines (RISA-2808);
 * null when git can't read them, and the brief says so.
 */
function mergedOf(repo: string, base: string | undefined, tip: string, topic: string): Set<number> | null {
  const merges = base == null ? null : gitOut(repo, "log", "--merges", "--format=%s", `${base}..${tip}`);
  return merges == null ? null : mergedSlices(merges.split("\n").filter(Boolean), topic);
}

/**
 * TOPIC's slice rerun model (redo-log.ts's `model` CLI, a child),
 * read from REPO's main checkout: opus once rerun, else null. A failure fails the command.
 */
function rerunOf(repo: string, topic: string): (n: number) => string | null {
  const main = mainOf(repo, topic);
  return (n: number) => {
    const r = spawnSync(process.execPath, [REDO, "model", main, topic, String(n)], { encoding: "utf8" });
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.status !== 0)
      refuse(`redo-log.ts model ${topic} ${n}: ${(r.error?.message || `exit ${r.status}`).trim()}`);
    return r.stdout.trim() || null;
  };
}

/** The slices TOPIC's code brief at TIP lists, each with its model (codeSlices). */
export function listedSlices(topic: string, tip: string): ListedSlices {
  const repo = repoHere();
  const { config } = loadConfig();
  if (isHotfix(topic, config)) return { shown: [], parts: true };
  const trunk: string = config.branches.trunk;
  const { start } = codeBriefStart({ records: recordsDir(), topic, tip, repo, trunk });
  const plan = planOf(topic, "plan", tip);
  if (plan == null)
    console.error(
      `${toolCmd.prd}: can't read ${topic}'s plan at ${tip.slice(0, 7)}: no slices listed, so no blocker's slice is checked`,
    );
  // A plan in parts lists no slices: its one builder fixes every blocker (RISA-4686).
  if (codeParts(plan)) return { shown: [], parts: true };
  const { shown } = codeSlices(plan, mergedOf(repo, start, tip, topic), rerunOf(repo, topic));
  return { shown, parts: false };
}

/** The items TEXTS name, each with its text; one that can't be read is said on stderr. */
async function itemsIn(...texts: string[]): Promise<ItemText[]> {
  // Backlog's door loads here alone, so `gate` and the rest load none of it.
  const { subjectIds } = await import("../../backlog/door.ts");
  const items = itemTexts(texts.flatMap((t) => subjectIds(loadConfig().config, t)));
  for (const item of items)
    if ("why" in item) console.error(`${toolCmd.prd}: the brief goes without ${item.id}'s text: ${item.why}`);
  return items;
}

/**
 * The backlog items the parts PLAN's landing brings name in their headings (codeParts): what a
 * builder's fixes are judged against where there is no PRD (RISA-4689). None for a plan of slices.
 */
async function partItems(plan: string | null): Promise<ItemText[]> {
  const parts = codeParts(plan);
  return parts ? itemsIn(...parts.shown.map((p) => p.heading)) : [];
}

/**
 * What hotfix TOPIC at TIP set out to fix: its items (its session record's, and those its own
 * commit subjects name) and its commits' messages since the trunk.
 */
async function hotfixAim(topic: string, tip: string, trunk: string) {
  const repo = repoHere();
  const base = trunkRef(repo, trunk);
  const own = (format: string): string =>
    (base && gitOut(repo, "log", "--reverse", "--no-merges", `--format=${format}`, `${base}..${tip}`)) ??
    refuse(`can't read the commits ${trunk}..${tip.slice(0, 7)} in ${repo}`);
  const { item } = hotfixRecord(topic, mainOf(repo, topic));
  return { items: await itemsIn(item, own("%s")), messages: own("%B").trim() };
}

/** A test file at this many seconds or more in the durations table is slow: a new case in it is asked about. */
const SLOW_FILE_SECS = 10;

/**
 * The cases ADDED (codePart's) in the test files REPO's durations table has as slow. Undefined with no table.
 * One that can't be read never stops a review: it is said on stderr, and the brief says the list is missing.
 */
function slowCases(repo: string, added: ReturnType<typeof codePart>["added"]): CodeInput["newCases"] {
  try {
    const seconds = readTableFiles(repo);
    const cases = added();
    if (!cases) throw new Error("git can't read the diff");
    return cases.filter(({ file }) => Number(seconds[file]) >= SLOW_FILE_SECS);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    const why = e instanceof Error ? e.message : String(e);
    console.error(`${toolCmd.prd}: the brief goes without the new cases of slow test files: ${why}`);
    return { why };
  }
}

/** Whether the project's code reviews are short (RISA-6229), in CONFIG, this checkout's by default. */
export const shortReviews = (config: Config = loadConfig().config): boolean =>
  config.landing?.shortReviews === true;

/** What the code brief of TOPIC at TIP in ROUND is told; PLAN and PRD null for a HOTFIX. */
export async function codeInput(
  { topic, tip, round }: { topic: string; tip: string; round: string },
  config: Config,
  { plan, prd, hotfix }: { plan: string | null; prd: string | null; hotfix: boolean },
): Promise<CodeInput> {
  const repo = repoHere();
  const trunk: string = config.branches.trunk;
  const whole = hotfix || codeParts(plan) !== null;
  const { start, added, ...part } = codePart(
    { records: recordsDir(), topic, tip, repo, trunk },
    round,
    whole,
  );
  const own = {
    ...part,
    short: shortReviews(config),
    // Its merge list starts where the diff does: slices merged before the go already have it (RISA-3099).
    merged: mergedOf(repo, start, tip, topic),
    // The running topics' hot files, for the slice rules' code checks (RISA-2117).
    hot: runningTopics(repo, topic),
    rerun: rerunOf(repo, topic),
    newCases: slowCases(repo, added),
  };
  if (hotfix) {
    const { items, messages } = await hotfixAim(topic, tip, trunk);
    return { ...own, items, hotfix: { messages } };
  }
  const items = prd === null ? await partItems(plan) : [];
  // A builder's landing with neither card nor item is judged against its plan alone: never in silence.
  const itemless = prd === null && !items.length && isBuilder(topic);
  if (itemless)
    console.error(
      `${toolCmd.prd}: no part of ${topic}'s landing names a backlog item, and it has no PRD: the brief goes without either`,
    );
  return { ...own, items, itemless, goals: codeGoals(plan, prd) };
}

/** The merged commandments (`risa doc principles`), or a one-line note naming what was missing. */
export function commandments(config: Config, root: string): string {
  try {
    const text = roleDoc("principles", { config, root });
    if (text.trim()) return text;
    return "(the commandments doc, `principles`, is empty: judge without it, and say so in your why line)";
  } catch (e) {
    if (!(e instanceof DocError)) throw e;
    return `(the commandments doc is missing: ${e.message}; judge without it, and say so in your why line)`;
  }
}
