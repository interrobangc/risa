// The slice slot command (RISA-1279): prints how many slices run on this machine against its budget, and takes,
// refreshes or gives back a start's claim on a slot. What counts is scheduling/slot-reading.ts, where it is read
// slot-facts.ts, a claim's file and lock slice-claims.ts.
//
// commands/new.sh waits, before a new slice's worktree, a restart or a --continue start, while the live slices
// reach the budget, claiming on each poll; so does `prompt slice --continue` (build/slot-wait.ts). A claim
// (--claim, RISA-2779) reads the budget under a lock, so of the starts racing for one freed slot exactly one
// takes it, and holds the slot until the slice is live or its start fails (RISA-2913).
//
//   node slice-budget.ts [--main M]           "<full|ok|off> <count> <budget> <stale> <holders>"
//                                             (<stale>: the stale worktrees, comma-joined, or -;
//                                             <holders>: each live slice as name(age), or -)
//   node slice-budget.ts [--main M] --say     one line for people (status)
//   node slice-budget.ts [--main M] --json    the whole reading
//   node slice-budget.ts [--main M] --claim S --state D [--hold SECS]
//                                             the plain line, its state the claim's (held, ok, full);
//                                             with --keep S too, a claim taken is handed on as below
//   node slice-budget.ts --release S --state D   S's claim given back (its start failed)
//   node slice-budget.ts --refresh S --state D   S's claim, if any, holds from now (progress)
//   node slice-budget.ts --keep S --state D      S's claim, if any, holds from now until S is live
import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";
import { sayUnread } from "../build/door.ts";
import { readSliceBudget } from "../scheduling/slot-facts.ts";
import { sayBudget, sayStale, whole } from "../scheduling/slot-reading.ts";
import { isMain } from "../shared/is-main.mjs";
import { CLAIM_MS, claimSlot, refreshClaim, releaseClaim, slicePath } from "./slice-claims.ts";

/** The program (the header's usage), which a rotation's front runs too: a slice's slot carried to its successor. */
export function budgetCommand(args: string[]) {
  let main = null;
  let mode = "";
  let claim: string | null = null;
  let release: string | null = null;
  let refresh: string | null = null;
  let untilLive = false;
  let state: string | null = null;
  let hold = CLAIM_MS;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--main") main = args[++i] ?? null;
    else if (args[i] === "--say" || args[i] === "--json") mode = args[i];
    else if (args[i] === "--claim") claim = args[++i] ?? null;
    else if (args[i] === "--release") release = args[++i] ?? null;
    else if (args[i] === "--refresh" || args[i] === "--keep") {
      untilLive = args[i] === "--keep";
      refresh = args[++i] ?? null;
    } else if (args[i] === "--state") state = args[++i] ?? null;
    else if (args[i] === "--hold" && whole(args[i + 1])) hold = Number(args[++i]) * 1000;
    else {
      console.error(
        `slice-budget.ts: unknown argument ${args[i]} (--main M, --say, --json, --claim S --state D [--hold SECS], --release|--refresh|--keep S --state D)`,
      );
      process.exit(2);
    }
  }
  if ((claim || release || refresh) && !state) {
    console.error("slice-budget.ts: --claim, --release, --refresh and --keep need --state <folder>");
    process.exit(2);
  }
  if (release && state) {
    releaseClaim(state, release);
    process.exit(0);
  }
  if (refresh && state && !claim) {
    refreshClaim(state, refresh, { untilLive });
    process.exit(0);
  }
  if (!main) {
    try {
      main = dirname(
        execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim(),
      );
    } catch (e) {
      // fallback: git exits 128 outside a repo
      if ((e as { status?: number }).status !== 128)
        console.error(`slice-budget: finding the main checkout failed: ${(e as Error).message}`);
      main = null;
    }
  }
  // A claim reads the budget once, under its lock (RISA-4066: a reading before it, thrown away,
  // doubled the claim's time); a claim that fails before its reading reads it then.
  let s: ReturnType<typeof readSliceBudget> | null = claim && state ? null : readSliceBudget(main);
  // A claim (RISA-2779): the line below with the claim's state ("held" or "ok" took a slot,
  // "full" took none) and count, the claims in force (their starts not up yet) named after the
  // holders as <name>(starting). A lock that stays taken says so on stderr; the line is then
  // the plain reading's, so a start never waits on the lock alone.
  if (claim && state) {
    const slice = claim;
    const folder = state;
    const claimOnce = () => {
      try {
        const c = claimSlot(
          folder,
          slice,
          () => {
            s = readSliceBudget(main);
            return { state: s.state, budget: s.budget, held: s.slices, starts: s.starts };
          },
          { holdMs: hold },
        );
        const r = s as ReturnType<typeof readSliceBudget>;
        const live = new Set(r.slices.map(slicePath));
        const starting = c.claims
          .filter((x) => !live.has(x.path) && x.path !== slicePath(slice))
          .map((x) => `${basename(x.path)}(starting)`);
        s = { ...r, state: c.state, count: c.count ?? r.count, held: [...r.held, ...starting] };
      } catch (e) {
        console.error(
          `slice-budget.ts: no claim for ${basename(slice)}, starting without one: ${(e as Error).message}`,
        );
        s = { ...(s ?? readSliceBudget(main)), state: "unclaimed" };
      }
    };
    claimOnce();
    // --claim with --keep: a claim taken is handed on in this one start (RISA-4573).
    if (refresh && (s as ReturnType<typeof readSliceBudget> | null)?.state !== "full")
      try {
        refreshClaim(folder, refresh, { untilLive });
      } catch (e) {
        console.error(
          `slice-budget.ts: couldn't hand on ${basename(refresh)}'s claim in ${folder}/.claims, which holds a slot until it expires: ${(e as Error).message}`,
        );
      }
  }
  if (!s) throw new Error("slice-budget.ts: no reading");
  if (mode === "--json") console.log(JSON.stringify(s));
  else if (mode === "--say")
    console.log([sayBudget(s), sayStale(s.stale), sayUnread(s.unread)].filter(Boolean).join("\n"));
  // The plain line commands/new.sh reads: state, count, budget, the stale records, then the live
  // slices by worktree name with their ages (its wait lines name the slices holding the slots). A
  // merge git couldn't read goes to stderr, never into the line.
  else {
    if (s.unread.length) console.error(sayUnread(s.unread));
    console.log(
      `${s.state} ${s.count ?? "-"} ${s.budget} ${s.stale.join(",") || "-"} ${s.held.join(",") || "-"}`,
    );
  }
}

if (isMain(import.meta.url)) budgetCommand(process.argv.slice(2));
