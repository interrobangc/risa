// The GitHub tests as one of `risa check-and-land`'s side-by-side checks (landing-call-0): the
// tier's verdict on a tip, found before it is asked for, and a failure split between the branch
// and the trunk by testing's blame (its door's ciEvidence). It decides no landing: `risa land` reads the
// same verdict again at the queue's head.
//
//   node ci-check.ts <branch> --base <trunk ref> --tip <40-hex sha> --main <main checkout> --answer <file> --minutes <n> [--static yes] [--local-check <p-id>] [--home <the builder's worktree>]
//
// Run in a worktree at the tip: the branch's, or a landing's, told which branch by name (LANDING_BRANCH). The log is stdout, the answer (check-answer.ts) goes in --answer.
// --static yes: the landing left the project's static check to this run (static-by.ts), so no verdict of an earlier commit stands for the tip.
// --local-check: the user's order on which a full check recorded in --home stands in for a run GitHub refused (local-check.ts).
// Exit 0 once it has answered, whatever the answer.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tellBrakes } from "../../ci/brake-notice.mjs";
import {
  atLeast,
  joinOrRequest,
  runsStatic,
  standingVerdict,
  staticDone,
  staticTierOf,
  verdictMeets,
} from "../../ci/ci-gate.mjs";
import { loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { type CiIo, type CiRun, ciClient, ciEvidence, ciFiling } from "../testing/door.ts";
import { type CheckAnswer, notRun, passed, writeAnswer } from "./check-answer.ts";
import { type Blamed, type Judged, blamedAnswer, verdictAnswer } from "./ci-answer.ts";
import { ciPorts } from "./ci-ports.ts";
import { localCheck, localFacts } from "./local-check.ts";

const { EXIT, kindOf, realIo, rerunInfra, verdictLines } = await ciClient();
const { backlogCalls, fileTrunkFailures } = await ciFiling();
const { blame, messageLine, readInfra } = await ciEvidence();

const LOOPS = join(import.meta.dirname, "..");
const RISA = join(LOOPS, "..", "bin", "risa");

/** The JSON line `blame` printed, or null when it couldn't split the verdict; its last line then says why. */
function blamedOf(lines: string[]): Blamed | null {
  const json = lines.find((l) => l.startsWith("{"));
  return json ? (JSON.parse(json) as Blamed) : null;
}

/**
 * The GitHub tests of BRANCH at TIP: passed with no run where none is due (NOWORKFLOW, or TIER
 * none), on green, on a flake (`land` files it, or gives the branch's own one fresh run), and where
 * every failure is the trunk's and none is on the brake list. A runner fault is rerun once, and one
 * that stays is no pass: the tests never ran. The verdict is the one the landing's gate will read
 * (ci-gate.mjs standingVerdict), so a commit past a green one asks for a run only where the gate would:
 * none for docs, a lower tier for a sync (RISA-5751). With STATICTIER, whose run is to make the static
 * check on the tip, one that reaches it is asked for whatever the proposal or a carried verdict says (RISA-5774).
 */
export async function ciCheck(
  {
    branch,
    tip,
    base,
    tier: proposed,
    noWorkflow,
    waitMin,
    staticTier = null,
    standIn,
  }: {
    branch: string;
    tip: string;
    base: string;
    tier: string;
    noWorkflow: boolean;
    waitMin: number;
    staticTier?: string | null;
    /** what a tip whose run at TIER GitHub refused passes on, or why it doesn't (local-check.ts) */
    standIn: (run: string, tier: string) => { word: string } | { no: string };
  },
  io: CiIo,
): Promise<CheckAnswer> {
  if (staticTier && noWorkflow)
    return notRun(
      "the static check was left to GitHub, and the project has no CI workflow: run the same call again",
    );
  // A proposal can change after the static check was left to the run: it still reaches that tier.
  const asked = staticTier ? atLeast(proposed, staticTier) : proposed;
  if (noWorkflow) return passed("none needed: the project has no CI workflow");
  if (asked === "none")
    return passed(
      "none run: the diff proposes no CI tier (land runs commands.toolingTests, else the whole commands.check, on this machine for a tooling change)",
    );
  const deadline = io.now() + waitMin * 60_000;
  const left = () => Math.max(1, Math.ceil((deadline - io.now()) / 60_000));
  const onVerdict = (v: any, r: CiRun) => {
    [verdict, run] = [v, r];
  };
  const standing = standingVerdict({ sha: tip, base, tier: asked }, io);
  if (standing === null) return notRun("git or GitHub can't be read");
  const none = { verdict: null, run: null, carried: null, need: asked, why: undefined };
  const found = staticTier && !runsStatic(standing, tip, staticTier) ? none : standing;
  if (found.why) io.log(found.why);
  const { carried, need: tier } = found;
  /** The commits whose verdicts stand for the tip, where they aren't its own. */
  const from = [carried?.verdict, found.verdict].filter((v) => v && v.commit !== tip);
  const stands = from.map((v) => `${v.kind} at ${v.ranTier} on ${String(v.commit).slice(0, 7)}`).join(", ");
  if (stands) io.log(`carried to ${tip.slice(0, 7)}: ${stands}`);
  let verdict: any = found.verdict;
  let run: CiRun | null = found.run;
  /** The answer where GitHub started no job of the run asked for. */
  const stoodIn = (refused: CiRun): CheckAnswer => {
    const said = standIn(String(refused.databaseId), tier);
    return "word" in said ? passed(said.word) : notRun(said.no);
  };
  // A runner fault gets one rerun. A run asked for or joined here had it already for an infra verdict (awaitRun).
  let reran = false;
  if (verdict && run) verdict = readInfra(io, verdict, run.databaseId);
  else {
    const got = await joinOrRequest({ tier, branch, sha: tip, waitMin }, io);
    const { code } = got;
    ({ verdict, run } = got);
    if (!verdict && got.refused) return stoodIn(got.refused);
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
    const judged = await judge({ verdict, branch, tip: String(verdict.commit), waitMin: left() }, io);
    const undone = staticTier && !("fault" in judged) && judged.result === "passed" && !staticDone(verdict);
    if (undone && verdict.failed?.unnamedJobs?.length)
      return {
        ...judged,
        result: "failed",
        note: "the static check was left to this run, and a job of it failed naming no test",
        findings: verdict.failed.unnamedJobs.map((job: string) => ({
          where: `the ${job} job`,
          what: "failed: the static check must pass on this very commit, whoever broke it",
        })),
      };
    if (!("fault" in judged) && !undone)
      return stands ? { ...judged, note: `${judged.note} (carried: ${stands})` } : judged;
    const fault = "fault" in judged ? judged.fault : "its static check never finished";
    const at = run?.url ? ` (${run.url})` : "";
    if (reran || !run) return notRun(`a runner fault, so the tests gave no answer: ${fault}${at}`);
    reran = true;
    const last: CiRun = run;
    verdict = null;
    const refused: CiRun[] = [];
    const onRefused = (r: CiRun) => void refused.push(r);
    await rerunInfra({ run: last, tier, branch, waitMin: left(), onVerdict, onRefused }, io);
    if (!verdict && refused[0]) return stoodIn(refused[0]);
    if (!verdict) return notRun(`a runner fault, and its rerun gave no verdict: ${fault}${at}`);
  }
}

/** A verdict's answer, or the runner fault (`fault`) that kept its tests from giving one. */
async function judge(
  { verdict, branch, tip, waitMin }: { verdict: any; branch: string; tip: string; waitMin: number },
  io: CiIo,
): Promise<Judged> {
  const kind = kindOf(verdict);
  const said = verdictAnswer(verdict, kind, messageLine);
  if (said) return said;
  const lines: string[] = [];
  // Said as it goes: the comparison may wait minutes for a run on the trunk, and a log that stops at the
  // verdict reads as a check that hangs (RISA-5672).
  io.log(`tests failed (a "${kind}" verdict): comparing with the trunk to tell whose the failures are`);
  const code = await blame(
    {
      ...{ branch, sha: tip, json: true, waitMin, progress: io.log },
      ...{ file: fileTrunkFailures, onCompared: tellBrakes },
    },
    { ...io, log: (line: string) => lines.push(line) },
  );
  for (const line of lines) io.log(line);
  const why = lines.at(-1) ?? `exit ${code}`;
  const split = blamedOf(lines);
  return blamedAnswer({ verdict, kind, split, why, code, clean: code === EXIT.green }, messageLine);
}

/** Whether the project has no CI workflow: land's own test (landing-lib.sh no_ci_workflow). */
export function noCiWorkflow(main: string, tip: string): boolean {
  const { trunk } = loadConfig().config.branches;
  const script = 'source "$1/landing/landing-lib.sh" && no_ci_workflow "$2" "$3" "$4"';
  return (
    spawnSync("bash", ["-c", script, "ci-check", LOOPS, main, trunk, tip], { stdio: "ignore" }).status === 0
  );
}

/** The tier `risa tier` proposes for the worktree's branch, as `pr` and `land` do; throws when it can't say. */
export function proposedTier(): string {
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
  const [base, tip, main, answer, minutes] = ["--base", "--tip", "--main", "--answer", "--minutes"].map((o) =>
    opts.get(o),
  );
  if (!branch || !base || !tip || !main || !answer || !minutes)
    throw new Error(
      "usage: ci-check.ts <branch> --base <ref> --tip <sha> --main <main> --answer <file> --minutes <n> [--static yes] [--local-check <p-id>] [--home <dir>]",
    );
  const noWorkflow = noCiWorkflow(main, tip);
  const tier = noWorkflow ? "none" : proposedTier();
  const staticTier = opts.has("--static") ? staticTierOf() : null;
  if (opts.has("--static") && !staticTier) throw new Error("--static: the tier data names no staticTier");
  const standIn = (run: string, tier: string) => {
    const { config } = loadConfig();
    const [order, dir] = [opts.get("--local-check") ?? "", process.cwd()];
    const facts = { main, home: opts.get("--home") ?? dir, dir, base, tip, config, env: process.env };
    return localCheck(
      { order, tip, tier, run, base, risa: config.tool.prd },
      localFacts({ ...facts, warn: (text) => console.error(text) }),
    );
  };
  const result = await ciCheck(
    { branch, tip, base, tier, noWorkflow, staticTier, standIn, waitMin: Number(minutes) },
    checkIo(),
  );
  writeAnswer(answer, result);
  console.log(`${result.result}: ${result.note}`);
}
