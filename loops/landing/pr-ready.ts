// A landing's pull request, on the branch's local tip: its open PR (opened when there is none), its
// head, Codex's verdict on it or what stands in for one, and the merge. The first refusal decides,
// and what comes after it is never asked. Each fact is a function, read where it is first needed;
// the program is pr-ready-acts.ts.
import { isTopicWave } from "./code-gate.ts";
import type { Cause, PhaseResult } from "./phase-result.ts";
import type { Need } from "./review-need.ts";

const short = (sha: string) => sha.slice(0, 7);
const refuse = (cause: Cause, why: string): PhaseResult => ({ outcome: "refuse", cause, why, exit: 1 });
const go = (values: Record<string, string>): PhaseResult => ({ outcome: "go", values });
const refused = (r: PhaseResult) => r.outcome === "refuse";

/** What the landing is of. */
export type Landing = {
  branch: string;
  /** the branch as the landing's command named it */
  what: string;
  trunk: string;
  /** what the project calls the tool's own command */
  risa: string;
  say(line: string): void;
};

export type OpenFacts = {
  /** the branch's open PR into the trunk: its number, "" with none; null when gh can't list them */
  find(): string | null;
  /** pr.sh, which pushes the trunk and the branch and opens it */
  open(): boolean;
  warn(line: string): void;
};

/** The number of the branch's open PR, one opened when there is none (RISA-1517); a go names it `number`. */
export function openPr(l: Landing, f: OpenFacts): PhaseResult {
  const unlisted = () => refuse("gh", `gh couldn't list ${l.branch}'s PRs (gh auth status?)`);
  let number = f.find();
  if (number === null) return unlisted();
  if (!number) {
    l.say(`no open PR from ${l.branch} into ${l.trunk}: opening it (${l.risa} pr ${l.what})`);
    if (f.open()) number = f.find();
    else f.warn("pr.sh couldn't open the PR (above)");
    if (number === null) return unlisted();
  }
  if (!number)
    return refuse(
      "gh",
      `no open PR from ${l.branch} into ${l.trunk}: open it with \`${l.risa} pr ${l.what}\``,
    );
  return go({ number });
}

/** The PR as GitHub has it, with Codex's verdict on it: its state (codex-verdict.ts's) and its line. */
export type Seen = { head: string; state: string; url: string; line: string };

/** What a branch's PRD row makes it (codex-type.sh's code_row); "" for a branch with none to read. */
export type Row = "standing" | "builder" | "topic" | "unread" | "";

export type Pr = Landing & {
  number: string;
  /** the trunk as the landing measures against it */
  base: string;
  /** a prd/ branch */
  prd: boolean;
  row: Row;
  /** what turned Codex's review off for the PR's type (codex-types.ts); "" when it is asked */
  codexOff: string;
  noReview: boolean;
  byUser: boolean;
  /** the order of the user's `byUser` is (on-order.ts), which stands for the code review alone; "": their word on this landing */
  order: string;
  /** land has synced the branch, so GitHub may lag its push */
  synced: boolean;
  /** Codex's state at the last reading, before land synced again; "" at the first */
  before: string;
  /** the minutes a review is waited for */
  wait: string;
};

export type PrFacts = {
  /** the branch's local tip */
  tip(): string;
  /** the reviews the diff of TIP against the trunk is owed, by what it is (review-need.ts) */
  need(tip: string): Need;
  /** the PR now: null when gh can't read it, "no verdict" when Codex's couldn't be said */
  read(): Seen | null | "no verdict";
  /** a moment for GitHub to show a push */
  pause(): void;
  /** the branch to origin, never forced */
  push(): boolean;
  /** review.sh waiting for Codex's review of the head, asked for again with AGAIN: its exit */
  review(again: boolean): number;
  /** the head's findings below P1 filed as backlog items and their threads resolved (codex-late-acts.ts) */
  fileLate(): void;
  /** the branch's code review (code-gate.ts codeGate) of TIP, as recorded by then (RISA-2247), Codex's own verdict beside it */
  codeGate(seen: Seen, tip: string): PhaseResult;
  /** the code review of TIP that stands in for Codex (code-gate.ts creditsGate) */
  creditsGate(because: string, tip: string): PhaseResult;
  /** whose word --no-review stands on for TIP (land-authorize.ts) */
  authorize(because: string, tip: string): PhaseResult;
};

/** The reads after a push, before GitHub's old head is taken at its word (RISA-1530, RISA-1612). */
const HEAD_READS = 6;

/** No Codex review of the head is coming: out of credits, or the repo has no environment at Codex. */
const cannot = ({ state }: Seen) => state === "out-of-credits" || state === "no-environment";

/**
 * The PR's checks on the branch's local tip. Asked again after each sync by land, `before` then
 * naming the verdict it had. A go names what the landing goes on with: `tip`, `head`, `state` and
 * `url`, and for its report `head_pushed` and `codex_off`; and `stand_in`, why the code review stood in for
 * Codex where it did, for the last look before the merge to ask it again (RISA-6011).
 */
export function prReady(p: Pr, f: PrFacts): PhaseResult {
  const tip = f.tip();
  let seen: Seen = { head: "", state: "", url: "", line: "" };
  // Asked for the tip in hand each time: a sync can change what the diff is. Where it leaves the code review
  // alone, no verdict of Codex's stands in for that, a clean one carried over later Markdown least of all.
  // Of the tip the merge is pinned to, and once: the branch can move meanwhile (RISA-6012).
  const { none: noneOwed, off: byChange } = f.need(tip);
  const offBy = p.codexOff || byChange;
  // The PR read into `seen`, again while GitHub still names the head before a push.
  const read = (pushed: boolean, unread: string): PhaseResult | null => {
    for (let left = HEAD_READS; ; f.pause()) {
      const now = f.read();
      if (!now) return refuse("gh", unread);
      if (now === "no verdict")
        return refuse("codex", `codex-review.ts printed no verdict on PR #${p.number}: nothing landed`);
      seen = byChange && now.state === "clean" ? { ...now, state: "not-asked" } : now;
      if (seen.head === tip || !pushed || --left === 0) return null;
    }
  };
  const gated = () => isTopicWave(p.prd, p.row, () => noneOwed);

  const first = read(p.synced, `gh couldn't read PR #${p.number}`);
  if (first) return first;
  const wave = gated();
  const topicWave = wave && p.row !== "unread";
  const rowUnread = wave && !topicWave;
  // No verdict of Codex's is needed: Codex is off for it, or the row is unread and its code review can land it.
  const noCodex = rowUnread || offBy ? "its code review names the local tip" : "";
  let codexOff = offBy && `no Codex review: turned off by ${offBy}`;

  // A stale head: land pushes the tip and reads again. Where Codex's verdict counts, it is asked about
  // the pushed tip below, as after a sync (RISA-3669).
  let headPushed = "";
  let staleHead = false;
  if (seen.head !== tip) {
    staleHead = !p.noReview && !noCodex;
    const was = `PR #${p.number}'s head was ${short(seen.head)}: land pushed ${p.branch}'s local tip ${short(tip)} to it`;
    if (!f.push()) {
      const next = `if origin's copy has moved, find out why first${staleHead ? `, then push it (\`${p.risa} pr ${p.what}\`), let Codex review it (\`${p.risa} review ${p.what} --wait\`) and land` : ""}`;
      return refuse(
        "stale-head",
        `PR #${p.number}'s head is ${short(seen.head)}, not ${p.branch}'s local tip ${short(tip)}, and the push failed (it is never forced: ${next})`,
      );
    }
    if (!staleHead) headPushed = `${was} (${noCodex || "--no-review"})`;
    p.say(headPushed || `${was}, for Codex to review`);
    const after = read(true, `gh couldn't read PR #${p.number} after the push`);
    if (after) return after;
    if (seen.head !== tip)
      return refuse(
        "stale-head",
        `PR #${p.number}'s head is ${short(seen.head)} after the push, not ${p.branch}'s local tip ${short(tip)}: nothing landed; run land again`,
      );
  }

  // Its code review is read before any wait for Codex: with none, it refuses here, naming the round.
  if (topicWave && seen.state !== "clean") {
    const review = f.codeGate(seen, tip);
    if (refused(review)) return review;
  }

  // Codex's review of the head, waited for inside the landing, so it keeps its place in the queue:
  // asked again where land's own sync staled a clean verdict (RISA-2245) or land pushed over a stale
  // head; one that runs already, or isn't taken up yet, only waited for (a second ask is noise, RISA-3763).
  const review = (): PhaseResult | null => {
    const running = seen.state === "waiting";
    const inPlace = `waits (up to ${p.wait} min) in its place`;
    const ask = `so it asks Codex to review ${short(tip)} and ${inPlace}`;
    p.say(
      running
        ? `${seen.line}: Codex is still reviewing ${short(tip)}, so land ${inPlace}`
        : staleHead
          ? `${seen.line}: land pushed the local tip over a stale PR head, ${ask}`
          : `${seen.line}: land's sync staled a clean verdict, ${ask}`,
    );
    const code = f.review(!running);
    const after = read(true, `gh couldn't read PR #${p.number} after Codex's review`);
    if (after) return after;
    if (seen.head !== tip)
      return refuse(
        "stale-head",
        `PR #${p.number}'s head moved to ${short(seen.head)} while Codex reviewed ${p.branch}'s tip ${short(tip)}: nothing landed; find out why, then land again`,
      );
    // Findings below P1 never hold a landing: filed, as check-and-land does on its own pass (RISA-6054). The
    // verdict read again decides, so one that couldn't be filed still holds it.
    if (code === 1 && seen.state !== "clean") {
      f.fileLate();
      const filed = read(true, `gh couldn't read PR #${p.number} after its small findings were filed`);
      if (filed) return filed;
      if (seen.head !== tip)
        return refuse(
          "stale-head",
          `PR #${p.number}'s head moved to ${short(seen.head)} while Codex's small findings on ${short(tip)} were filed: nothing landed; find out why, then land again`,
        );
    }
    if (seen.state === "clean") return null;
    // No review is coming: the code review lands it, a fix topic's builder's too.
    if ((p.row === "topic" || p.row === "builder") && cannot(seen)) return null;
    const why =
      code === 1
        ? "Codex found findings on it"
        : code === 4
          ? "Codex is out of credits"
          : code === 75
            ? `no review of it within ${p.wait} min`
            : `review.sh exited ${code}`;
    const step = running
      ? `Codex's review of ${short(tip)}, after waiting for Codex's running review,`
      : `the re-review land asked for after ${staleHead ? "its push" : "its sync"}`;
    return refuse(
      "codex",
      `${step} isn't clean (${why}; ${seen.line}): nothing landed; \`${p.risa} review ${p.what}\`, then land again`,
    );
  };
  const due = seen.state === "waiting" || (seen.state === "stale" && (staleHead || p.before === "clean"));
  if (due && !p.noReview && !noCodex && !noneOwed) {
    const answer = review();
    if (answer) return answer;
  }

  const { state, line } = seen;
  let standIn = "";
  /** The code review in Codex's place, BECAUSE none of its is coming; the user's word may pass it instead. */
  const inItsPlace = (because: string) => {
    const answer = f.creditsGate(because, tip);
    if (answer.values?.reviewed) standIn = because;
    return answer;
  };
  const clean = state === "clean";
  if (!clean && noneOwed)
    p.say(
      `${line}: no review needed, the diff against ${p.base} is only ordinary docs or a move of the Risa pin (PR #${p.number} is open with the local tip as its head)`,
    );
  else if (topicWave && codexOff)
    p.say(`codex: not asked (turned off by ${offBy}; its code review gates it)`);
  else if (!clean && codexOff && !rowUnread) {
    const stand = inItsPlace(`Codex's review is turned off by ${offBy}`);
    if (refused(stand)) return stand;
  } else if (topicWave && cannot(seen)) p.say(`${line}: landing on its code review alone`);
  else if (!clean && noCodex)
    p.say(
      `${line}: not gating on its own (the PRD row couldn't be read: a code go for the tip or a clean verdict lands it)`,
    );
  else if (!clean) {
    if (!p.noReview)
      return refuse(
        "codex",
        `Codex's verdict on PR #${p.number} isn't clean (${line}): \`${p.risa} review ${p.what}\`; --no-review needs a skeptic's go (--skeptic <id>) or --by-user`,
      );
    // Read again after a sync, the user's word holds and is noted once; a skeptic's go names a tip,
    // and carries to the synced one or not (land-skeptic.ts landCarriedGo; RISA-2534). A code go
    // stands in only while Codex is out of credits, so the refusal names Codex's state (RISA-2656).
    const why = `Codex isn't out of credits on ${short(tip)} (${line}), so a code skeptic's go doesn't stand in`;
    const word =
      state === "out-of-credits"
        ? inItsPlace("Codex is out of credits")
        : p.order
          ? refuse("codex", `${why}, nor does --order ${p.order}, which stands for the code review alone`)
          : p.before && p.byUser
            ? go({})
            : f.authorize(why, tip);
    if (refused(word)) return word;
    p.say(`${line}: merging without a clean review (--no-review)`);
  } else {
    codexOff = "";
    p.say(line);
  }
  if (gated()) {
    const last = f.codeGate(seen, tip);
    if (refused(last)) return last;
  }
  const report = { head_pushed: headPushed, codex_off: codexOff };
  return go({ tip, head: seen.head, state, url: seen.url, ...report, stand_in: standIn });
}

export type MergeFacts = {
  /** gh's merge: whether it went in, and what it said on stderr */
  merge(): { ok: boolean; err: string };
  /** an error of GitHub's worth another try (landing-lib.sh's gh_transient) */
  transient(err: string): boolean;
  /** GitHub says the PR is merged */
  merged(): boolean;
  /** the wait after try N */
  pause(n: number): void;
  say(line: string): void;
  warn(text: string): void;
};

const MERGE_TRIES = 3;

/**
 * The merge, tried again on a transient GitHub error; after each, the PR is read first, since a 502
 * can land the merge: one GitHub made is never made twice (RISA-2103). WHERE names the PR and how to resume.
 */
export function mergePr(where: { number: string; url: string; resume: string }, f: MergeFacts): PhaseResult {
  for (let n = 1; ; n++) {
    const { ok, err } = f.merge();
    if (ok) return go({});
    if (err) f.warn(err);
    if (f.transient(err)) {
      f.pause(n);
      if (f.merged()) {
        f.say(`PR #${where.number} merged despite GitHub's error`);
        return go({});
      }
      if (n < MERGE_TRIES) {
        f.warn(`a transient GitHub error on the merge: trying again (${n + 1}/${MERGE_TRIES})`);
        continue;
      }
    }
    return refuse(
      "gh",
      `gh couldn't merge PR #${where.number} (${where.url}): see the PR, then \`${where.resume}\` (it finishes the landing if the merge went in, else undoes it)`,
    );
  }
}
