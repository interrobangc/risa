// What a CI verdict means for a landing (ci-check.ts asks for it): green, a flake, the trunk's own failures,
// the brake list, a runner fault. Pure: the verdict, whose its failures are and each one's message are
// handed in.
import { branchBrake } from "../../ci/gate.mjs";
import type { CiFailure as Failure, CiPlaced as Placed } from "../testing/door.ts";
import { type CheckAnswer, type CheckFinding, notRun, passed } from "./check-answer.ts";

/** What `ci blame --json` prints for a file or brake verdict. */
export type Blamed = {
  partial: boolean;
  setup: { job: string; step: string }[];
  devFailures: (Placed & { item: string | null })[];
  branchFailures: Placed[];
  unknown: Placed[];
  starved: Placed[];
};

/** A failure's message, one line, or null (testing's messageLine). */
export type MessageOf = (f: Failure) => string | null | undefined;

/** The answer, or the runner fault (`fault`) that kept the tests from giving one. */
export type Judged = CheckAnswer | { fault: string };

/** A failed test as a finding: its file (else its job), its name and its message, and SAYS when its owner needs a word. */
const finding = (f: Failure, message: MessageOf, says = ""): CheckFinding => ({
  where: f.file || `the ${f.job} job`,
  what: `${[f.name, message(f)].filter(Boolean).join(": ") || "failed"}${says && ` (${says})`}`,
});

/** The jobs a verdict names when no test or file is. */
const jobsOf = (verdict: any): Failure[] =>
  verdict.failed?.files?.length ? [] : (verdict.failed?.jobs ?? []).map((job: string) => ({ job }));

/** The verdict's flaky tests, named. */
const flakyOf = (verdict: any, message: MessageOf): CheckFinding[] =>
  (verdict.flaky ?? []).map((f: Failure) => finding(f, message, "flaky: passed on its rerun"));

/** What VERDICT of KIND says by itself, or null when whose its failures are decides (blamedAnswer). */
export function verdictAnswer(verdict: any, kind: string, message: MessageOf): Judged | null {
  if (kind === "green") return passed(`green at ${verdict.ranTier}`);
  if (kind === "flake")
    return passed(`a flake at ${verdict.ranTier}: failed, then passed on its rerun`, {
      others: flakyOf(verdict, message),
    });
  if (kind === "infra") return { fault: (verdict.infra?.jobs ?? []).join(", ") || "the run died" };
  if (kind !== "file" && kind !== "brake") return notRun(`a verdict this version can't read (${kind})`);
  return null;
}

/**
 * What VERDICT says once its failures are placed: SPLIT, or null with WHY they can't be. CLEAN: the
 * blame ended with no failure of the branch's.
 */
export function blamedAnswer(
  {
    verdict,
    kind,
    split,
    why,
    code,
    clean,
  }: { verdict: any; kind: string; split: Blamed | null; why: string; code: number; clean: boolean },
  message: MessageOf,
): Judged {
  const flaky = flakyOf(verdict, message);
  if (!split) {
    const tests: Failure[] = verdict.failed?.tests ?? [];
    const named = tests.length
      ? tests
      : [...(verdict.failed?.files ?? []).map((file: string) => ({ file })), ...jobsOf(verdict)];
    return {
      result: "failed",
      note: `${kind}, and whose the failures are can't be said (${why})`,
      findings: named.map((f: Failure) => finding(f, message, "its owner is unknown")),
      others: flaky,
    };
  }
  const { devFailures, branchFailures, unknown, starved, setup, partial } = split;
  const brakes = devFailures.filter((f) => branchBrake(verdict, f));
  const findings = [
    ...branchFailures.map((f) => finding(f, message)),
    ...unknown.map((f) =>
      finding(
        f,
        message,
        f.passedOnTrunk ? "its owner is unknown: it passed once on the trunk" : "its owner is unknown",
      ),
    ),
    ...brakes.map((f) =>
      finding(f, message, `the trunk's, on the brake list: land refuses it${f.item ? `; ${f.item}` : ""}`),
    ),
    ...(partial ? [{ where: "the run", what: "its list of failures is incomplete: see the run" }] : []),
  ];
  const faults = [
    ...starved.map((f) => finding(f, message, "a starved runner, not the branch's")),
    ...setup.map(({ job, step }) => ({
      where: `the ${job} job`,
      what: `failed in its setup step (${step}), before any test`,
    })),
  ];
  const trunks = devFailures
    .filter((f) => !brakes.includes(f))
    .map((f) => finding(f, message, `the trunk's, not the branch's${f.item ? `: ${f.item}` : ""}`));
  const others = [...trunks, ...faults, ...flaky];
  if (findings.length) return { result: "failed", note: `${kind} at ${verdict.ranTier}`, findings, others };
  if (faults.length) return { fault: faults.map((f) => `${f.where} ${f.what}`).join("; ") };
  if (!clean) return notRun(`blame ended with exit ${code} and named no failure`, { others });
  return passed(`${kind}: every failure is the trunk's`, { others });
}
