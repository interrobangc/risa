// The GitHub tests as one of `risa check-and-land`'s side-by-side checks (landing-call-0): the
// tier's verdict on a tip, found before it is asked for, and a failure split between the branch
// and the trunk by today's blame (ci/ci-blame.mjs). It decides no landing: `risa land` reads the
// same verdict again at the queue's head.
//
//   node ci-check.ts <branch> --tip <40-hex sha> --main <main checkout> --answer <file> --minutes <n>
//
// Run in the branch's worktree. The log is stdout, the answer (check-answer.ts) goes in --answer.
// Exit 0 once it has answered, whatever the answer.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tellBrakes } from "../../ci/brake-notice.mjs";
import { type Failure, type Placed, messageLine } from "../../ci/blame.mjs";
import { blame } from "../../ci/ci-blame.mjs";
import { branchBrake, verdictMeets } from "../../ci/gate.mjs";
import { readInfra } from "../../ci/job-causes.mjs";
import { loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { type CiIo, type CiRun, ciClient, ciFiling } from "../testing/door.ts";
import { type CheckAnswer, type CheckFinding, notRun, passed, writeAnswer } from "./check-answer.ts";
import { ciPorts } from "./ci-ports.ts";

const { EXIT, findVerdict, kindOf, realIo, requestRun, rerunInfra, verdictLines } = await ciClient();
const { backlogCalls, fileTrunkFailures } = await ciFiling();

const LOOPS = join(import.meta.dirname, "..");
const RISA = join(LOOPS, "..", "bin", "risa");

/** What `ci blame --json` prints for a file or brake verdict. */
type Blamed = {
  partial: boolean;
  setup: { job: string; step: string }[];
  devFailures: (Placed & { item: string | null })[];
  branchFailures: Placed[];
  unknown: Placed[];
  starved: Placed[];
};

/** A failed test as a finding: its file (else its job), its name and its message, and SAYS when its owner needs a word. */
const finding = (f: Failure, says = ""): CheckFinding => ({
  where: f.file || `the ${f.job} job`,
  what: `${[f.name, messageLine(f)].filter(Boolean).join(": ") || "failed"}${says && ` (${says})`}`,
});

/** The JSON line `blame` printed, or null when it couldn't split the verdict; its last line then says why. */
function blamedOf(lines: string[]): Blamed | null {
  const json = lines.find((l) => l.startsWith("{"));
  return json ? (JSON.parse(json) as Blamed) : null;
}

/**
 * The GitHub tests of BRANCH at TIP: passed with no run where none is due (NOWORKFLOW, or TIER
 * none), on green, on a flake (`land` files it, or gives the branch's own one fresh run), and where
 * every failure is the trunk's and none is on the brake list. A runner fault is rerun once, and one
 * that stays is no pass: the tests never ran.
 */
export async function ciCheck(
  {
    branch,
    tip,
    tier,
    noWorkflow,
    waitMin,
  }: { branch: string; tip: string; tier: string; noWorkflow: boolean; waitMin: number },
  io: CiIo,
): Promise<CheckAnswer> {
  if (noWorkflow) return passed("none needed: the project has no CI workflow");
  if (tier === "none") return passed("none needed: docs and tooling only (land runs the tooling tests)");
  const deadline = io.now() + waitMin * 60_000;
  const left = () => Math.max(1, Math.ceil((deadline - io.now()) / 60_000));
  const onVerdict = (v: any, r: CiRun) => {
    [verdict, run] = [v, r];
  };
  const found = findVerdict({ sha: tip, accept: (v: any) => verdictMeets(v, tier) }, io);
  if (found === null) return notRun("GitHub can't be reached");
  let verdict: any = found.verdict;
  let run: CiRun | null = found.run;
  // A runner fault gets one rerun. A run asked for or joined here had it already for an infra verdict (awaitRun).
  let reran = false;
  if (verdict && run) verdict = readInfra(io, verdict, run.databaseId);
  else {
    const code = await requestRun({ tier, branch, sha: tip, waitMin, onVerdict }, io);
    if (!verdict)
      return notRun(
        code === EXIT.timeout ? `no verdict within ${waitMin} min` : "the run gave no verdict: see its log",
      );
    reran = kindOf(verdict) === "infra";
  }
  for (;;) {
    for (const line of verdictLines(verdict)) io.log(line);
    if (!verdictMeets(verdict, tier))
      return notRun(`the run reached ${verdict.ranTier ?? "no tier"}, below ${tier}`);
    const judged = await judge({ verdict, branch, tip, waitMin: left() }, io);
    if (!("fault" in judged)) return judged;
    const at = run?.url ? ` (${run.url})` : "";
    if (reran || !run) return notRun(`a runner fault, so the tests gave no answer: ${judged.fault}${at}`);
    reran = true;
    const last: CiRun = run;
    verdict = null;
    await rerunInfra({ run: last, tier, branch, waitMin: left(), onVerdict }, io);
    if (!verdict) return notRun(`a runner fault, and its rerun gave no verdict: ${judged.fault}${at}`);
  }
}

/** A verdict's answer, or the runner fault (`fault`) that kept its tests from giving one. */
async function judge(
  { verdict, branch, tip, waitMin }: { verdict: any; branch: string; tip: string; waitMin: number },
  io: CiIo,
): Promise<CheckAnswer | { fault: string }> {
  const kind = kindOf(verdict);
  const flaky: CheckFinding[] = (verdict.flaky ?? []).map((f: Failure) =>
    finding(f, "flaky: passed on its rerun"),
  );
  if (kind === "green") return passed(`green at ${verdict.ranTier}`);
  if (kind === "flake")
    return passed(`a flake at ${verdict.ranTier}: failed, then passed on its rerun`, { others: flaky });
  if (kind === "infra") return { fault: (verdict.infra?.jobs ?? []).join(", ") || "the run died" };
  if (kind !== "file" && kind !== "brake") return notRun(`a verdict this version can't read (${kind})`);

  const lines: string[] = [];
  const code = await blame(
    { branch, sha: tip, json: true, waitMin, file: fileTrunkFailures, onCompared: tellBrakes },
    { ...io, log: (line: string) => lines.push(line) },
  );
  for (const line of lines) io.log(line);
  const split = blamedOf(lines);
  if (!split) {
    const why = lines.at(-1) ?? `exit ${code}`;
    const tests: Failure[] = verdict.failed?.tests ?? [];
    const named = tests.length
      ? tests
      : [...(verdict.failed?.files ?? []).map((file: string) => ({ file })), ...jobsOf(verdict)];
    return {
      result: "failed",
      note: `${kind}, and whose the failures are can't be said (${why})`,
      findings: named.map((f: Failure) => finding(f, "its owner is unknown")),
      others: flaky,
    };
  }
  const { devFailures, branchFailures, unknown, starved, setup, partial } = split;
  const brakes = devFailures.filter((f) => branchBrake(verdict, f));
  const findings = [
    ...branchFailures.map((f) => finding(f)),
    ...unknown.map((f) =>
      finding(
        f,
        f.passedOnTrunk ? "its owner is unknown: it passed once on the trunk" : "its owner is unknown",
      ),
    ),
    ...brakes.map((f) =>
      finding(f, `the trunk's, on the brake list: land refuses it${f.item ? `; ${f.item}` : ""}`),
    ),
    ...(partial ? [{ where: "the run", what: "its list of failures is incomplete: see the run" }] : []),
  ];
  const faults = [
    ...starved.map((f) => finding(f, "a starved runner, not the branch's")),
    ...setup.map(({ job, step }) => ({
      where: `the ${job} job`,
      what: `failed in its setup step (${step}), before any test`,
    })),
  ];
  const trunks = devFailures
    .filter((f) => !brakes.includes(f))
    .map((f) => finding(f, `the trunk's, not the branch's${f.item ? `: ${f.item}` : ""}`));
  const others = [...trunks, ...faults, ...flaky];
  if (findings.length) return { result: "failed", note: `${kind} at ${verdict.ranTier}`, findings, others };
  if (faults.length) return { fault: faults.map((f) => `${f.where} ${f.what}`).join("; ") };
  if (code !== EXIT.green) return notRun(`blame ended with exit ${code} and named no failure`, { others });
  return passed(`${kind}: every failure is the trunk's`, { others });
}

/** The jobs a verdict names when no test or file is. */
const jobsOf = (verdict: any): Failure[] =>
  verdict.failed?.files?.length ? [] : (verdict.failed?.jobs ?? []).map((job: string) => ({ job }));

/** Whether the project has no CI workflow: land's own test (shared/lib.sh no_ci_workflow). */
function noCiWorkflow(main: string, branch: string): boolean {
  const { trunk } = loadConfig().config.branches;
  const script = 'source "$1/shared/lib.sh" && no_ci_workflow "$2" "$3" "$4"';
  return (
    spawnSync("bash", ["-c", script, "ci-check", LOOPS, main, trunk, branch], { stdio: "ignore" }).status ===
    0
  );
}

/** The tier `risa tier` proposes for the worktree's branch, as `pr` and `land` do; throws when it can't say. */
function proposedTier(): string {
  const r = spawnSync(RISA, ["--no-pin", "tier"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  const tier = /^(\S+) \(/.exec(r.stdout ?? "")?.[1];
  if (r.status !== 0 || !tier) throw new Error(`risa tier proposed no tier (exit ${r.status})`);
  return tier;
}

/** What the check reaches the machine through: the client's real Io, the ports and the backlog's calls. */
export const checkIo = () => ({ ...realIo(ciPorts()), ...backlogCalls() });

if (isMain(import.meta.url)) {
  const [branch, ...argv] = process.argv.slice(2);
  const opts = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) opts.set(argv[i]!, argv[i + 1] ?? "");
  const [tip, main, answer, minutes] = ["--tip", "--main", "--answer", "--minutes"].map((o) => opts.get(o));
  if (!branch || !tip || !main || !answer || !minutes)
    throw new Error("usage: ci-check.ts <branch> --tip <sha> --main <main> --answer <file> --minutes <n>");
  const noWorkflow = noCiWorkflow(main, branch);
  const result = await ciCheck(
    { branch, tip, tier: noWorkflow ? "none" : proposedTier(), noWorkflow, waitMin: Number(minutes) },
    checkIo(),
  );
  writeAnswer(answer, result);
  console.log(`${result.result}: ${result.note}`);
}
