// Finishing a plan (RISA-1280): `land plan/<topic>` runs finishPlan before its merge,
// and for a store topic with no plan branch (its planner's checkout is detached at
// the trunk) in place of one. A row flagged `draft` finishes only on a skeptic's
// plan pass (skeptic-placement): the topic's newest plan record made since its draft
// began (skeptics.ts planVerdict: used or not, of any age) is a pass-1 `go` or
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
// CLI:
//   node landing/plan-finish.ts <topic> [--branch B] [--trunk T] [--repo R] [--skeptic-dir D] [--check]
//       finish TOPIC's plan; --check judges only, clearing nothing. Exit 1 with the
//       reason on stderr on a refusal, then a line `refusal-code: <code>` (RefusalCode) for
//       callers that branch on which refusal fired (RISA-3015); 3 (CARD_EXIT) on a card
//       refusal, 2 on a usage or read failure. A check whose finish would change nothing
//       (no draft, no card, no plans leak to judge) ends its stdout with IDLE_LINE, so
//       land.sh starts no second process for it (RISA-3465).
//   node landing/plan-finish.ts --start <topic> [--skeptic-dir D]   stamp the draft's start
//       (skeptics.ts markPlanStart).
// The skeptic dir is --skeptic-dir, else skeptics.ts's skepticDir for the main checkout; the backlog is this tool's (`commands/backlog-front.ts`, run in --repo).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { askPort, askWaitCommand, asksDir as mainAsksDir } from "../commands/card-facts.ts";
import { loadConfig, planningStore, toolCmd } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import "../config/config-or-exit.ts";
import {
  NO_CARD_WAIT,
  cardIn,
  formatted,
  localPath,
  planFile,
  planHome,
  planPath,
  planText as savedPlanText,
  stampCard,
  verifyCard,
} from "../planning/door.ts";
import {
  SkepticError,
  markPlanStart,
  planVerdict,
  skepticDir as defaultSkepticDir,
} from "../asks/skeptics.ts";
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
  prdSet?: (topic: string, change: string) => void;
  home?: () => string;
  planText?: () => string | null;
  asksDir?: () => string;
  now?: number;
};

/**
 * A draft refusal's code (RISA-2983): the plan skeptic's pass 1 said redesign, or no
 * passing verdict since the draft began. Callers branch on it, never on the reason's words.
 */
export type DraftRefusal = "draft-redesign" | "draft-no-verdict";

/** Any non-card refusal's code: a draft's, no registry row and no branch, or plan files leaked. */
export type RefusalCode = DraftRefusal | "no-row" | "plans-leak";

/** A check's last stdout line when the finish would change nothing (FinishResult's idle). */
export const IDLE_LINE = "finish: nothing to change";

/** The CLI's stderr line naming a refusal's code (after the reason). */
export const REFUSAL_CODE_PREFIX = "refusal-code: ";

/** finishPlan's result: ok with cleared, verdict and card, or a refusal with its reason, code and cause. */
export type FinishResult = {
  ok: boolean;
  cleared?: boolean;
  verdict?: Record<string, any> | null;
  card?: Record<string, any> | null;
  /** A check's: the finish would change nothing (no draft, no card, no leak to judge), so it needn't run (RISA-3465). */
  idle?: boolean;
  reason?: string;
  code?: RefusalCode;
  cause?: "card";
};

/**
 * Judge, and unless CHECK finish, TOPIC's plan.
 * rows and prdSet default to the backlog's `prd list --json` and `prd set` in REPO; home
 * to plan-home.ts's planHome (the leak check is only a store topic's); planText to the
 * PRD as saved (plan-home.ts's planText: the store's copy, or BRANCH's for a repo topic);
 * asksDir to card-facts.ts's.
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
  prdSet = (t, change) => backlog(repo, ["prd", "set", t, change]),
  home = () => planHome(config, topic),
  planText = () => savedPlanText(config, repo, topic, "prd", branch ? { ref: branch } : {}),
  asksDir = () => mainAsksDir(process.env, repo),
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
        const port = askPort(asksDir());
        const v: { ok: boolean; reason?: string; ask?: any } = verifyCard(text, {
          port,
          topic,
          waitLine: askWaitCommand,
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
      verdict,
      card: card?.ask ?? null,
      idle: !draft && !card && !leakJudged,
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
  if (!draft) return { ok: true, cleared: false, verdict: null, card: card?.ask ?? null };
  prdSet(topic, "flags-=draft");
  return { ok: true, cleared: true, verdict, card: card?.ask ?? null };
}

/** The main checkout, from the worktree list of the current directory. */
const mainCheckout = () => {
  const out = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  return out.split("\n")[0].replace(/^worktree /, "");
};

function main(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      branch: { type: "string" },
      trunk: { type: "string" },
      repo: { type: "string" },
      "skeptic-dir": { type: "string" },
      check: { type: "boolean" },
      start: { type: "string" },
    },
  });
  const skepticDir = values["skeptic-dir"] || defaultSkepticDir(mainCheckout);
  if (values.start) {
    markPlanStart(skepticDir, values.start);
    return 0;
  }
  const [topic] = positionals;
  if (!topic || positionals.length > 1) {
    console.error(
      "usage: landing/plan-finish.ts <topic> [--branch B] [--trunk T] [--repo R] [--skeptic-dir D] [--check] | --start <topic>",
    );
    return 2;
  }
  const result = finishPlan({
    topic,
    branch: values.branch ?? null,
    config: loadConfig().config,
    repo: values.repo ?? process.cwd(),
    ...(values.trunk ? { trunk: values.trunk } : {}),
    skepticDir,
    check: values.check ?? false,
  });
  if (!result.ok) {
    console.error(result.reason);
    if (result.code) console.error(`${REFUSAL_CODE_PREFIX}${result.code}`);
    return result.cause === "card" ? CARD_EXIT : 1;
  }
  if (result.verdict)
    console.log(`${topic}'s plan: skeptic ${result.verdict.id} said ${result.verdict.verdict}`);
  if (result.card) console.log(`${topic}'s card: ${result.card.id}`);
  if (result.cleared) console.log(`${topic}: no longer a draft in the PRD registry`);
  if (result.idle) console.log(IDLE_LINE);
  return 0;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof SkepticError ? e.message : `plan-finish: ${(e as Error).message}`);
    process.exitCode = 2;
  }
}
