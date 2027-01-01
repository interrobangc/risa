// Finishing a plan (RISA-1280): `land plan/<topic>` runs finishPlan before its merge,
// and for a store topic with no plan branch (its planner's checkout is detached at
// the trunk) in place of one. A row flagged `draft` finishes only on a skeptic's
// plan pass (skeptic-placement): the topic's newest plan record made since its draft
// began (review/door.ts planVerdict: used or not, of any age) is a pass-1 `go` or
// `findings` (applied, then landed), any pass-2 record (the narrow pass after a
// redesign: there is no third), or a `send-back` with the row flagged `hold` (records
// written before the one pass) or one an ask used (its `usedAt`: the user was asked, so a
// hold lifted before the land doesn't refuse it, RISA-2196). A pass-1 `redesign` refuses: run the narrow second
// pass (the brief's `--earlier`, recorded `--pass 2`) first. A record with no pass is
// pass 1. A store topic's
// (planHome "store": the store holds its PRD or plan)
// branch may change no file under the plans folder (its plans are the store's, so
// one there is a leak from before the move). On success the row loses `draft`
// (`prd set <topic> flags-=draft`), keeping its other flags. A row without `draft`
// (planned before the flag) is judged only for the leak.
//
// The card gate (card-gate): after the skeptic's verdict passes, a `draft` row neither
// `standing` nor `replan`, with `planning.card` not false, needs its PRD as saved to carry
// a `## Card` section that verifies (planning's verifyCard, on the asks folder every asks
// reader uses); a draft or `replan` row whose PRD carries one anyway is verified the same
// way. Unless --check, a verified card is stamped (stampCard: `planned` on an unanswered
// card, the topic's late cards dismissed) before draft is cleared; a finish stopped between
// the two is simply run again. A card refusal, the hub unreachable included, has its own
// cause (`cause: "card"`, exit CARD_EXIT).
//
// What it needs of a machine (RISA-6299): a `draft` or `replan` row's saved plan must carry its `Needs:` line
// (planning's planNeeds). The needs it names are marked on the row in the write that clears `draft`, or in one of
// their own on a `replan` row; no mark is ever taken off.
//
// The command is commands/plan-finish-front.ts, which hands in the asks and the command that waits on one.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import { planningStore, toolCmd } from "../config/config.ts";
import { needFlag } from "../config/machine-needs.ts";
import {
  type AskPort,
  NO_CARD_WAIT,
  cardIn,
  formatted,
  localPath,
  planFile,
  planHome,
  planNeeds,
  planPath,
  planText as savedPlanText,
  stampCard,
  verifyCard,
} from "../planning/door.ts";
import { planVerdict } from "../review/door.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

/** The CLI's exit code for a card refusal (land.sh records it under the cause `card`). */
export const CARD_EXIT = 3;

/** A thrown hub failure (hub-db.ts's HubDown or HubOld), by name: the card couldn't be read. */
const hubFailed = (e: unknown) => e instanceof Error && (e.name === "HubDown" || e.name === "HubOld");

/** Run the backlog in REPO; its stdout, or throws with its stderr. */
const backlog = (repo: string, args: string[]) => {
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, ...args], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(
      `${toolCmd.backlog} ${args.join(" ")}: ${(r.stderr || r.error?.message || "failed").trim()}`,
    );
  return r.stdout;
};

/**
 * Where land formats TOPIC's card to compare it with the saved PRD: the worktree copy plans
 * save formats (plan-copy.ts), so a project's Prettier override or ignore for its plans folder
 * applies alike; the store path only with no worktree copy (RISA-3167).
 */
export function cardFormatPath(config: Record<string, any>, repo: string, topic: string): string {
  const local = localPath(config, repo, topic, "prd");
  return existsSync(local)
    ? local
    : (planPath(config, topic, "prd") ?? basename(planFile(config, topic, "prd")));
}

/** The files BRANCH changes against TRUNK (three dots) under PLANS. */
export function plansLeak(repo: string, trunk: string, branch: string, plans: string) {
  const out = execFileSync("git", ["-C", repo, "diff", "--name-only", `${trunk}...${branch}`], {
    encoding: "utf8",
  });
  const folder = plans.replace(/\/+$/, "") + "/";
  return out.split("\n").filter((f: string) => f.startsWith(folder));
}

/** finishPlan's input. */
export type FinishInput = {
  topic: string;
  branch?: string | null;
  config: Record<string, any>;
  repo?: string;
  trunk?: string;
  skepticDir: string;
  check?: boolean;
  rows?: () => { topic: string; flags?: string[] }[];
  prdSet?: (topic: string, ...changes: string[]) => void;
  home?: () => string;
  planText?: () => string | null;
  plan?: () => string | null;
  /** the asks, as the card gate's port */
  asks: () => AskPort;
  /** the command that waits for an ask's answer, as a refusal names it */
  waitLine: (ask: any) => string;
  now?: number;
};

/**
 * A draft refusal's code (RISA-2983): the plan skeptic's pass 1 said redesign, or no
 * passing verdict since the draft began. Callers branch on it, never on the reason's words.
 */
export type DraftRefusal = "draft-redesign" | "draft-no-verdict";

/** Any non-card refusal's code: a draft's, no registry row and no branch, plan files leaked, or a plan that doesn't say what it needs of a machine. */
export type RefusalCode = DraftRefusal | "no-row" | "plans-leak" | "needs-unsaid";

/** A check's last stdout line when the finish would change nothing (FinishResult's idle). */
export const IDLE_LINE = "finish: nothing to change";

/** The CLI's stderr line naming a refusal's code (after the reason). */
export const REFUSAL_CODE_PREFIX = "refusal-code: ";

/** finishPlan's result: ok with cleared, verdict and card, or a refusal with its reason, code and cause. */
export type FinishResult = {
  ok: boolean;
  cleared?: boolean;
  /** the needs the finish marked on the row, or a check would have it mark */
  marked?: string[];
  verdict?: Record<string, any> | null;
  card?: Record<string, any> | null;
  /** A check's: the finish would change nothing (no draft, no card, no leak to judge, no mark to add), so it needn't run (RISA-3465). */
  idle?: boolean;
  reason?: string;
  code?: RefusalCode;
  cause?: "card";
};

/**
 * Judge, and unless CHECK finish, TOPIC's plan.
 * rows and prdSet default to the backlog's `prd list --json` and `prd set` in REPO; home
 * to plan-home.ts's planHome (the leak check is only a store topic's); planText to the
 * PRD as saved (plan-home.ts's planText: the store's copy, or BRANCH's for a repo topic), and plan to the plan
 * from the same place.
 */
export function finishPlan({
  topic,
  branch = null,
  config,
  repo = process.cwd(),
  trunk = config.branches.trunk,
  skepticDir,
  check = false,
  rows = () => JSON.parse(backlog(repo, ["prd", "list", "--json"])),
  prdSet = (t, ...changes) => backlog(repo, ["prd", "set", t, ...changes]),
  home = () => planHome(config, topic),
  planText = () => savedPlanText(config, repo, topic, "prd", branch ? { ref: branch } : {}),
  plan = () => savedPlanText(config, repo, topic, "plan", branch ? { ref: branch } : {}),
  asks,
  waitLine,
  now = Date.now(),
}: FinishInput): FinishResult {
  const row = rows().find((r) => r.topic === topic) ?? null;
  if (!row && !branch)
    return { ok: false, code: "no-row", reason: `${topic} has no registry row and no plan branch` };
  const leakJudged = Boolean(branch && planningStore(config) && home() === "store");
  if (branch && leakJudged) {
    const leaked = plansLeak(repo, trunk, branch, config.paths.plans);
    if (leaked.length)
      return {
        ok: false,
        code: "plans-leak",
        reason: `${branch} changes plan files, and ${topic}'s plans are the store's: ${leaked.join(", ")} (drop them from the branch)`,
      };
  }
  const flags = row?.flags ?? [];
  const draft = flags.includes("draft");
  const verdict: Record<string, any> | null = draft ? planVerdict(skepticDir, topic) : null;
  const pass = verdict ? (verdict.pass ?? 1) : null;
  const passes =
    pass === 2 ||
    verdict?.verdict === "go" ||
    verdict?.verdict === "findings" ||
    (verdict?.verdict === "send-back" && (flags.includes("hold") || Boolean(verdict.usedAt)));
  if (draft && !passes) {
    if (verdict?.verdict === "redesign")
      return {
        ok: false,
        code: "draft-redesign",
        reason: `${topic}'s plan is a draft: the plan skeptic's pass 1 (${verdict.id}) said redesign. Redesign, then run the narrow second pass (\`${toolCmd.prd} prompt skeptic plan --earlier <file>\`) and record its verdict with --pass 2, then land`,
      };
    const said = !verdict
      ? "no plan skeptic verdict since its draft began"
      : `the plan skeptic's newest verdict is ${verdict.id}'s ${verdict.verdict}, the row isn't held and no ask used it`;
    return {
      ok: false,
      code: "draft-no-verdict",
      reason: `${topic}'s plan is a draft: ${said}. Run the plan pass (\`${toolCmd.prd} prompt skeptic plan\`) and record its verdict, then land`,
    };
  }
  const marked: string[] = [];
  if (row && (draft || flags.includes("replan"))) {
    const said = planNeeds(plan());
    if (said.ok === false)
      return { ok: false, code: "needs-unsaid", reason: `${topic}'s plan can't be finished: ${said.why}` };
    marked.push(...said.needs.map(needFlag).filter((flag) => !flags.includes(flag)));
  }
  const gate = row && config.planning?.card !== false && (draft || flags.includes("replan"));
  const required = gate && draft && !flags.includes("standing") && !flags.includes("replan");
  const refuse = (reason: string) => ({
    ok: false as const,
    reason,
    cause: "card" as const,
  });
  const unread = (e: Error) =>
    refuse(
      `${topic}'s card could not be read (${e.message}): the hub must be reachable to finish a plan, so rerun once it is`,
    );
  let card = null;
  if (gate) {
    try {
      const text = planText();
      if (required || (text != null && cardIn(text))) {
        const port = asks();
        const v: { ok: boolean; reason?: string; ask?: any } = verifyCard(text, {
          port,
          topic,
          waitLine,
          unwaitedOk: () => flags.includes(NO_CARD_WAIT),
          // The card as the saved PRD was formatted (RISA-3160): Prettier rewrites a quote's `land-*`.
          format: (md: string) => formatted(repo, cardFormatPath(config, repo, topic), md),
        });
        if (!v.ok) return refuse(v.reason!);
        card = { port, ask: v.ask };
      }
    } catch (e) {
      if (hubFailed(e)) return unread(e as Error);
      throw e;
    }
  }
  if (check)
    return {
      ok: true,
      cleared: false,
      marked,
      verdict,
      card: card?.ask ?? null,
      idle: !draft && !card && !leakJudged && !marked.length,
    };
  if (card) {
    try {
      const stamped: { ok: boolean; reason?: string } = stampCard(card.port, card.ask, { topic, now });
      if (!stamped.ok) return refuse(stamped.reason!);
    } catch (e) {
      if (hubFailed(e)) return unread(e as Error);
      throw e;
    }
  }
  // One write: a row out of draft is one a machine may start, so its marks are on it by then.
  const changes = [
    ...(draft ? ["flags-=draft"] : []),
    ...(marked.length ? [`flags+=${marked.join(",")}`] : []),
  ];
  if (changes.length) prdSet(topic, ...changes);
  return { ok: true, cleared: draft, marked, verdict, card: card?.ask ?? null };
}

/** What the command says of TOPIC's finish, on stdout and stderr, and its exit. */
export function finishSays(topic: string, r: FinishResult): { out: string[]; err: string[]; code: number } {
  if (!r.ok) {
    const code = r.code ? [`${REFUSAL_CODE_PREFIX}${r.code}`] : [];
    return { out: [], err: [String(r.reason), ...code], code: r.cause === "card" ? CARD_EXIT : 1 };
  }
  const out = [
    r.verdict && `${topic}'s plan: skeptic ${r.verdict.id} said ${r.verdict.verdict}`,
    r.card && `${topic}'s card: ${r.card.id}`,
    !r.idle && r.marked?.length && `${topic}'s needs of a machine: ${r.marked.join(", ")}`,
    r.cleared && `${topic}: no longer a draft in the PRD registry`,
    r.idle && IDLE_LINE,
  ];
  return { out: out.filter((l) => typeof l === "string"), err: [], code: 0 };
}
