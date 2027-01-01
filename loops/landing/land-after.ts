// The steps past a landing's merge, in order, each recorded in the journal before it runs, so
// a landing cut off at one resumes at it. A plain landing enters at `mark`; a resume at the
// step the journal's decision names (land-journal.ts). What each step does is handed in
// (Acts); here are the order, what is skipped, what a resume doesn't repeat, and how it ends.
import { LOCAL_STEPS, PR_STEPS } from "./land-journal.ts";
import type { PhaseResult } from "./phase-result.ts";

/** A landing whose merge is in, as its journal tells it. */
export type Landed = {
  path: "pr" | "local";
  branch: string;
  kind: "prd" | "hotfix" | "plan";
  /** the PR's number, on the PR path */
  number: string;
  /** whether it brought code: a report and a notice are due */
  code: boolean;
  /** whether the report's place was chosen before the merge */
  report: boolean;
  /** whether the gate saw flakes to file */
  flakes: boolean;
  resume: boolean;
  /** steps the journal says ran before a cut-off */
  noticed: boolean;
  splitsFiled: boolean;
  quarantined: boolean;
};

/** What the steps do. None throws for a step that only warns: the landing is in. */
export type Acts = {
  say(line: string): void;
  /** record STEP as the one about to run (the tests' cut-off comes just before) */
  record(step: string): void;
  /** STEP has nothing to do and shares the last record: only the tests' cut-off */
  pass(step: string): void;
  note(field: string): void;
  /** the declines of the next landing start after this one */
  mark(): void;
  report(): void;
  notice(): void;
  /** whether the quarantine's commit is owed and must take its turn in the landing queue */
  quarantineQueues(): boolean;
  /** the local trunk up to GitHub's merge; false when it stopped */
  devSync(): boolean;
  /** the closed items' quarantine lines leave the trunk */
  dropQuarantine(): void;
  /** the gate's flakes filed; false when some weren't */
  fileFlakes(): boolean | Promise<boolean>;
  /** the command that files them by hand, or "" with none to file */
  flakeRetry(): string;
  fileSplits(): void;
  /** the quarantine lines this landing made stale leave the trunk */
  staleQuarantine(): void;
  hotfixItems(): void;
  topicDone(): void;
  install(): void;
  /** the project's own command after a landing (hooks.landed), before the record goes: one cut off runs again on the resume */
  landed(): Promise<void>;
  /** the trunk's one CI run owed for landings a recorded check stood in for (local-check.ts), once GitHub ran this one's */
  owedRun(): void;
  services(): void;
  /** CodeRabbit's new findings on the last merged PRs filed, where the project names a topic for them */
  codeRabbit(): void;
  /** the journal's record goes; false when it couldn't */
  dropJournal(): boolean;
  nextSteps(): void;
  /** the command that resumes this landing */
  resumeCommand: string;
};

/** The steps past the merge on PATH, in order. */
export const stepsAfter = (path: Landed["path"]): string[] => {
  const steps = path === "pr" ? PR_STEPS : LOCAL_STEPS;
  return steps.slice(steps.indexOf("merge") + 1, steps.indexOf("end"));
};

/** Whether STEP has nothing to do on this landing. */
export function stepIdle(step: string, l: Landed): boolean {
  if (step === "to-test") return !l.code || !l.report;
  if (step === "notice") return !l.code;
  if (step === "flakes") return !l.flakes;
  if (step === "splits") return l.kind === "plan";
  return false;
}

/** The exit of a landing that is in, but for the flakes, or the journal's record. */
export const FLAKES_UNFILED = 5;
export const JOURNAL_LEFT = 3;

/**
 * The steps from FROM on, then what follows them all. A go names the exit; or, with
 * `queue`, that the quarantine's commit waits for the landing queue, which land.sh enters
 * before it comes back at dev-sync with QUEUED.
 */
export async function landAfter(l: Landed, from: string, acts: Acts, queued = false): Promise<PhaseResult> {
  const steps = stepsAfter(l.path);
  const start = steps.indexOf(from);
  if (start < 0)
    return {
      outcome: "refuse",
      cause: "resume",
      why: `no step ${from} to finish from on the ${l.path} path`,
      exit: 1,
    };
  let filed = true;
  let idleBefore = false;
  for (const step of steps.slice(start)) {
    // Steps with nothing to do share the first one's record: a resume runs only those again.
    const idle = stepIdle(step, l);
    if (idle && idleBefore) acts.pass(step);
    else acts.record(step);
    idleBefore = idle;

    if (step === "mark") acts.mark();
    else if (step === "to-test") acts.report();
    else if (step === "notice") {
      if (l.noticed) acts.say("notice: its step ran before the cut-off");
      else if (l.code) {
        acts.notice();
        acts.note("noticed");
      }
    } else if (step === "dev-sync") {
      if (l.resume && !l.quarantined && !queued && acts.quarantineQueues())
        return { outcome: "go", values: { queue: "quarantine" } };
      const retry = acts.flakeRetry();
      if (!acts.devSync())
        return {
          outcome: "refuse",
          cause: "queue",
          why: `PR #${l.number} is merged on GitHub, but dev-sync stopped: fix what it says, then \`${acts.resumeCommand}\` (it syncs dev${retry && `, then files the flakes: \`${retry}\``})`,
          exit: 1,
        };
      if (!l.quarantined) acts.dropQuarantine();
    } else if (step === "flakes") {
      if (l.flakes) filed = await acts.fileFlakes();
    } else if (step === "splits") {
      if (l.splitsFiled) acts.say("splits: its step ran before the cut-off");
      else if (!idle) {
        acts.fileSplits();
        acts.note("splitsFiled");
      }
    }
  }
  // Past both paths' steps, so the trunk here holds the merge.
  acts.staleQuarantine();
  if (l.kind === "hotfix") acts.hotfixItems();
  if (l.kind === "prd") acts.topicDone();
  acts.install();
  await acts.landed();
  acts.owedRun();
  acts.services();
  if (!acts.dropJournal()) return { outcome: "go", values: { exit_code: String(JOURNAL_LEFT) } };
  // The landing is over: a slow GitHub holds none of it, and what one leaves the next one files.
  if (l.path === "pr") acts.codeRabbit();
  acts.nextSteps();
  return { outcome: "go", values: { exit_code: String(filed ? 0 : FLAKES_UNFILED) } };
}

/** Why the services aren't restarted on the landed commit, or "" when they are. */
export function restartSkip(
  at: { landed: string; head: string; ref: string; holds: () => boolean },
  trunk: string,
): string {
  if (at.ref !== `refs/heads/${trunk}`) return `the main checkout isn't on ${trunk}`;
  if (at.landed !== at.head && !at.holds())
    return `the main checkout isn't at the landed tip ${at.landed.slice(0, 7)}`;
  return "";
}

/** An install command that installs nothing. */
export const installsNothing = (command: string): boolean => ["true", ":", "exit 0"].includes(command.trim());

/** Whether a landing's changed files need the main checkout's install. */
export const needsInstall = (changed: string[]): boolean =>
  changed.some((f) => /(^|\/)package\.json$|^pnpm-lock\.yaml$/.test(f));

/** Why the main checkout, the user's, isn't installed in, or "" when it is safe. */
export function installRefusal(
  at: { branch: string; holds: () => boolean; status: () => string | null },
  landed: string,
  trunk: string,
): string {
  if (at.branch !== trunk) return `it isn't on ${trunk}`;
  if (!at.holds()) return `it isn't at the landed tip ${landed.slice(0, 7)}`;
  const status = at.status();
  if (status === null) return "git couldn't read its status";
  return status ? "it has uncommitted changes to the lockfile or a package.json" : "";
}
