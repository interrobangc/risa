// What Codex itself says of its account's limits (RISA-6315): a `codex app-server` of its own, asked
// `account/rateLimits/read` and ended. It starts no thread and no turn, and took 3 seconds when tried (Codex
// 0.177.4). What it doesn't give is a limit's problem in words, never a 0.
import { spawn } from "node:child_process";
import { finite } from "../../shared/finite.ts";
import { timeOf } from "../../shared/time-of.ts";
import { allFailed, askFolder, killAtExit } from "../ask-run.ts";
import type { LimitName, LimitsAnswer } from "../login.ts";
import { CODEX } from "./home.ts";
import { snapshotLimits } from "./log.ts";
import { RpcRefusal, connect } from "./rpc.ts";
import type { GetAccountRateLimitsResponse } from "./rpc.ts";

type Env = Record<string, string | undefined>;
type Child = ReturnType<typeof spawn>;

/** The longest one asking may take. */
export const ASK_LIMIT_MS = 60_000;
/** How long an app-server told to end may take before it is killed. */
const END_MS = 2_000;
const NAMES = ["five_hour", "weekly"] as const satisfies readonly LimitName[];

/** The snapshot of the account's own limits in ANSWER: `account/rateLimits/read`'s, which may hold other meters' too. */
export const ownSnapshot = (answer: GetAccountRateLimitsResponse | null | undefined) =>
  answer?.rateLimitsByLimitId?.codex ?? answer?.rateLimits;

/** ANSWER, app-server's, as the two limits: each by its window's length, never its place. Pure. */
export function parseLimits(answer: GetAccountRateLimitsResponse | null | undefined): LimitsAnswer {
  const { fiveHour, sevenDay } = snapshotLimits(ownSnapshot(answer));
  const given = { five_hour: fiveHour, weekly: sevenDay };
  const out: LimitsAnswer = { windows: {}, problems: {}, cost: null };
  for (const name of NAMES) {
    const percent = finite(given[name]?.percent);
    if (percent === null) out.problems[name] = "Codex's answer didn't give this limit";
    else out.windows[name] = { percent, resetsAt: timeOf(given[name]?.resetsAt) };
  }
  return out;
}

/** CHILD told to end (its stdin closed, SIGTERM), and killed when it hasn't in END_MS. */
function end(child: Child, over: () => void) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return over();
  const timer = setTimeout(() => child.kill("SIGKILL"), END_MS);
  child.once("exit", () => {
    clearTimeout(timer);
    over();
  });
  child.stdin?.end();
  child.kill("SIGTERM");
}

/** The problem E, an asking's failure, is told as, and what the machine's own log is told beside it. */
function failure(e: unknown): { problem: string; fault?: string } {
  const { code, message } = e as NodeJS.ErrnoException;
  if (code === "ENOENT") return { problem: "Codex isn't installed where Risa looks for it" };
  // Its words may name the login.
  const fault = String(message ?? e).replace(/\S+@\S+/g, "<address>").slice(0, 300); // prettier-ignore
  return e instanceof RpcRefusal
    ? { problem: "Codex refused to give its limits (logged out, or its service is out)", fault }
    : { problem: "Codex's app-server failed before it gave its limits", fault };
}

/**
 * The limits of the account at DIR (null: ENV's own), Codex's home, asked of Codex under ENV; never rejects. The
 * app-server is ended once it has answered, after LIMITMS, and when this process exits.
 */
export async function askLimits(
  dir: string | null,
  { env = process.env, limitMs = ASK_LIMIT_MS }: { env?: Env; limitMs?: number } = {},
): Promise<LimitsAnswer> {
  let child: Child | undefined;
  let over = () => {};
  let timer: NodeJS.Timeout | undefined;
  try {
    const run = (child = spawn(CODEX, ["app-server"], {
      cwd: askFolder(env),
      env: { ...env, ...(dir && { CODEX_HOME: dir }) } as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "ignore"],
    }));
    over = killAtExit(() => void run.kill("SIGKILL"));
    const failed = new Promise<never>((_, reject) => run.on("error", reject));
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), limitMs)));
    const asked = connect(run, { version: "risa" }).then((rpc) =>
      rpc.request<GetAccountRateLimitsResponse>("account/rateLimits/read"),
    );
    const answer = await Promise.race([asked, failed, late]);
    if (answer === null) return allFailed(NAMES, `Codex didn't answer within ${limitMs / 1000} seconds`);
    return parseLimits(answer);
  } catch (e) {
    const { problem, fault } = failure(e);
    return { ...allFailed(NAMES, problem), ...(fault && { fault }) };
  } finally {
    clearTimeout(timer);
    if (child) end(child, over);
  }
}
