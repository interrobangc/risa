// The prompt of the agent that builds one slice (RISA-4803): `risa prompt slice <topic> <n>
// [--continue]`, its facts gathered from the plan, the backlog, the slice's worktree and its rerun log,
// and the text asked of agent roles, which gathers nothing. --continue is an agent picking up an
// interrupted slice: once nothing refuses it, it takes a slice slot (slot-wait.ts) before the rest is read.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isFixTopic } from "../review/door.ts";
import { backlogIds, branchKinds, planningStore } from "../config/config.ts";
import { prompt, stepsUpTo } from "../roles/door.ts";
import type { Prompt, PromptFacts } from "../roles/door.ts";
import { byHere, commonFacts, gathering, PromptRefusal, runScript, whyOf } from "../sessions/door.ts";
import type { Env, Gathering } from "../sessions/door.ts";
import { briefAndTail } from "./slice-brief.ts";
import type { ListedItems } from "./slice-brief.ts";
import { formatFields, planFile, planText, sliceFields } from "../planning/door.ts";
import type { SliceFields } from "../planning/door.ts";
import { attemptTag, redoBriefPath, redoModel } from "./redo-log.ts";
import { sliceRunsAlone } from "./slice-live.ts";
import { recordName, sliceWorktree } from "./slice-name.ts";
import { waitForSlot } from "./slot-wait.ts";
import { checkoutHere, planningConfig, prdAt } from "./topic-prompt.ts";

const BACKLOG = fileURLToPath(new URL("../commands/backlog-front.ts", import.meta.url));

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Git's answer in MAIN; "" when it has none. */
function git(main: string, ...args: string[]): string {
  try {
    return execFileSync("git", ["-C", main, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch {
    // fallback: no such branch, tag or file there
    return "";
  }
}

/** TOPIC's plan: the copy in HERE, else its home's, else its branch's; "" when none can be read. */
function planOf(g: Gathering, here: string, topic: string, branch: string): string {
  const { project, main, env } = g;
  const file = planFile(project.config, topic, "plan");
  if (existsSync(join(here, file))) return readFileSync(join(here, file), "utf8");
  if (planningStore(project.config) !== null)
    try {
      const text = planText(planningConfig(g), main, topic, "plan", { ref: branch, env });
      if (text) return text;
    } catch (e) {
      console.error(`prompt: ${topic}'s plan can't be read from the store: ${said(e)}`);
    }
  return git(main, "show", `${branch}:${file}`);
}

/** Slice N's fields in PLAN. A landed fix, or a field that can't stand, refuses the prompt. */
function fieldsOf(plan: string, topic: string, n: number, config: Record<string, any>): SliceFields {
  const fields = sliceFields(plan, n);
  // A fix topic's landed slices move to its history (RISA-2546), and none is ever started again.
  if (isFixTopic(topic) && plan && !fields.found)
    throw new PromptRefusal(
      `slice ${n} is not in ${planFile(config, topic, "plan")}: a landed slice is in ${planFile(config, topic, "history")} (status-trim), and is never restarted`,
    );
  if (fields.errors.length)
    throw new PromptRefusal(fields.errors.map((e) => `error: slice ${n}: ${e}`).join("\n"));
  return fields;
}

/** Where a slice works: its worktree and branches, the scope of its subjects, and the project whose code it is. */
type Place = {
  main: string;
  config: Record<string, any>;
  worktree: string;
  branch: string;
  topicBranch: string;
  scope: string;
};

/** Where slice N of TOPIC works in this project. */
function placeHere({ project, main }: Gathering, topic: string, n: number): Place {
  const kinds = branchKinds(project.config);
  return {
    main,
    config: project.config,
    worktree: sliceWorktree(main, topic, n),
    branch: kinds.branch("slice", topic, n),
    topicBranch: kinds.branch("prd", topic),
    scope: topic,
  };
}

/** What a slice's prompt needs of another area, asked only for a slice that needs it. */
export type SliceSources = {
  /** The side project called REPO, and what the work of HOME's TOPIC is called there; or why it isn't here. */
  sideOf: (
    repo: string,
    of: { home: string; topic: string; env: Env },
  ) => Promise<{ refusal: string } | { main: string; config: Record<string, any>; names: SideNames }>;
};
type SideNames = {
  topic: string;
  prd: string;
  slice: (n: number) => string;
  /** Its worktree, from the side's main checkout. */
  sliceWorktree: (n: number) => string;
};

type Side = Exclude<Awaited<ReturnType<SliceSources["sideOf"]>>, { refusal: string }> & { repo: string };

/**
 * Slice N's fields in PLAN, and the side project they name. What makes no prompt refuses: fieldsOf's, and a side that
 * isn't here. A start asks it of the plan it would go by, before it stops a session (slice-start.ts).
 */
export async function sectionOf(
  plan: string,
  topic: string,
  n: number,
  { config, env }: { config: Record<string, any>; env: Env },
  { sideOf }: SliceSources,
): Promise<{ fields: SliceFields; side: Side | null }> {
  const fields = fieldsOf(plan, topic, n, config);
  const { repo } = fields;
  if (!repo || repo === config.name) return { fields, side: null };
  const side = await sideOf(repo, { home: config.name, topic, env });
  if ("refusal" in side) throw new PromptRefusal(side.refusal);
  return { fields, side: { repo, ...side } };
}

/** Where slice N works in SIDE: its worktree and branches there. */
function placeIn({ main, config, names }: Side, n: number): Place {
  return {
    main,
    config,
    worktree: join(main, names.sliceWorktree(n)),
    branch: names.slice(n),
    topicBranch: names.prd,
    scope: names.topic,
  };
}

/**
 * TOPIC's backlog items, read in the main checkout: those a start through commands/new.sh has read
 * already (RISA_SLICE_ITEMS, commands/start-read.ts), else the command's.
 */
async function itemsOf(topic: string, { env, main }: Gathering): Promise<ListedItems> {
  if (env.RISA_SLICE_ITEMS && existsSync(env.RISA_SLICE_ITEMS))
    return { json: readFileSync(env.RISA_SLICE_ITEMS, "utf8") };
  const args = ["list", "--prd", topic, "--json", "--notes"];
  const { out, err, failed } = await runScript(BACKLOG, args, { env, cwd: main });
  if (failed === null) return { json: out };
  const why = whyOf(err) || "backlog list failed";
  console.error(`prompt: ${topic}'s backlog items can't be read: ${why}`);
  return { failed: why };
}

/** Whether the slice has a stack: what its worktree has (commands/new.sh decides), else what its plan says. */
function hasStack(worktree: string, planned: boolean): boolean {
  const file = join(worktree, ".env.loop");
  return existsSync(file) ? /^SLOT=[0-9]/m.test(readFileSync(file, "utf8")) : planned;
}

/** The attempt a rerun builds on: its tag, and where it left the topic's branch; null: it left no branch to review. */
function attemptOf({ main, scope, topicBranch }: Place, n: number): PromptFacts["slice"]["attempt"] {
  const tag = attemptTag(scope, n);
  if (!git(main, "rev-parse", "--verify", "--quiet", `refs/tags/${tag}`)) return null;
  // The first parent of the oldest first-parent merge that brought the attempt in: its second parent
  // is on the tag's own first-parent line, so it is never an earlier slice's merge, nor a sync.
  const own = new Set(git(main, "rev-list", "--first-parent", tag).split("\n"));
  const merges = git(main, "log", "--first-parent", "--merges", "--format=%P", topicBranch).split("\n");
  const brought = merges.map((l) => l.split(" ")).findLast(([, second]) => second && own.has(second));
  return { tag, base: brought?.[0] ?? git(main, "merge-base", topicBranch, tag) };
}

/** Whether slice N's rerun is recorded, in the checkout whose log and branches are its own. */
function rerunRecorded({ main, scope }: Place, n: number, slice: string, env: Env): boolean {
  try {
    return redoModel(main, scope, n, env) !== null;
  } catch (e) {
    console.error(
      `slice ${slice}: couldn't read whether its rerun is recorded (${said(e)}): the prompt treats it as not rerun; check its rerun log before starting`,
    );
    return false;
  }
}

/** The slice's prompt for the command's ARGS after its kind, in ENV as shared/lib.sh leaves it. */
export async function slicePrompt(
  [topic, number, ...flags]: string[],
  env: Env,
  sources: SliceSources,
): Promise<Prompt> {
  if (!topic || !/^\d+$/.test(number ?? "")) throw new PromptRefusal("slice <topic> <n> [--continue]");
  const n = Number(number);
  const slice = `${topic}-${n}`;
  const ownSession = Boolean(env.RISA_SLICE_HEADLESS);
  const ownStart = ownSession || Boolean(env.RISA_SLICE_OWN_START);
  // A slice that is a session of its own: a second agent on its worktree would fight it (RISA-912).
  // That session's own start isn't asked: it refuses a held slice itself (RISA-4573); nor is that session.
  const itself = byHere(env as NodeJS.ProcessEnv, null).session === recordName(topic, String(n));
  if (!ownStart && !itself && sliceRunsAlone(topic, String(n), env as NodeJS.ProcessEnv))
    throw new PromptRefusal(
      `slice ${n} runs headless as ${recordName(topic, n)}: spawn no agent; its hand-off comes through risa watch`,
    );
  const other = flags.find((f) => f !== "--continue");
  if (other !== undefined) throw new PromptRefusal(`slice takes --continue, not ${other}`);
  const continuing = flags.length > 0;

  const g = gathering(env);
  const common = commonFacts(g);
  const { config } = g.project;
  const here = checkoutHere(g.main);
  const home = placeHere(g, topic, n);
  const plan = planOf(g, here, topic, home.topicBranch);
  const { fields, side } = await sectionOf(plan, topic, n, { config, env }, sources);
  const place = side ? placeIn(side, n) : home;

  // A start that holds a slot already waited there (RISA-3527), or its predecessor hands it on (RISA-3646).
  if (continuing && !env.RISA_SLICE_SLOT_HELD)
    await waitForSlot(
      { slice, worktree: place.worktree, main: place.main, loops: join(g.main, ".loops") },
      env,
    );

  const prd = prdAt(g, here, topic);
  const { brief, commitTail } = briefAndTail(
    { planText: plan, prdText: prd ?? "", n, topic, config },
    await itemsOf(topic, g),
    backlogIds(config),
    (line) => console.error(`prompt: ${line}`),
  );
  const rerun = rerunRecorded(place, n, slice, env);
  const attempt = rerun ? attemptOf(place, n) : null;
  // A code review's blockers, or why it stepped up: read first, unless the start leads with its text.
  const redoBrief = redoBriefPath(place.main, place.scope, n, env);
  const { commands, stack } = place.config;
  return prompt("slice", {
    ...common,
    // In a side, this topic's own Risa (plain `risa` there runs the side's pinned release), and the
    // side's check and formatter.
    ...(side
      ? {
          commands: {
            ...common.commands,
            prd: join(here, "bin/risa"),
            check: commands.check,
            format: commands.format,
          },
        }
      : {}),
    topic,
    hasPrd: prd !== null,
    n,
    continuing,
    worktree: place.worktree,
    branch: place.branch,
    topicBranch: place.topicBranch,
    scope: place.scope,
    fields: formatFields(fields).split("\n"),
    warnings: fields.warnings,
    side: side ? { project: side.repo, home: here } : null,
    commitTail,
    brief: brief && brief.replace(/\n+$/, ""),
    redoBrief: !env.RISA_REDO_BRIEF_LED && existsSync(redoBrief) ? redoBrief : null,
    testFile: Boolean(commands.testFile),
    ownSession,
    stack: hasStack(place.worktree, fields.stack) ? { portEnv: stack?.portEnv ?? null } : null,
    attempt,
    // Not on the model a rerun takes already, and not yet built again.
    mayStepUp: !rerun && stepsUpTo("slice", fields.model) !== null,
  });
}
