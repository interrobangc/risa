// The lander's own agent jobs for real, for one case of its review and one of its wake: `risa job` as
// this repo runs it, the side session a stub claude's (no Claude session) that stays up until ended.
import { jobsIn } from "./job-record.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { bgClaudeStub } from "./bg-claude-stub.ts";
import { spawnGroup } from "./test-temp.mjs";
import { readRecords } from "../jobs/door.ts";
import { resultPath } from "../sessions/agent-job-result.ts";
import { defaultDeps } from "../dispatch/lander.ts";

/** Takes the stand-ins for jobs and agents out of DEPS, the stub's files under ROOT. */
export function realAgentJobs(deps: any, root: string) {
  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  const session = spawnGroup("sleep", ["120"], { stdio: "ignore", limit: 120 });
  const config = join(root, "agent-risa.json");
  writeFileSync(config, readFileSync(FIXTURE_CONFIG, "utf8"));
  const env = {
    ...deps.env,
    PATH: process.env.PATH,
    RISA_CONFIG: config,
    RISA_CLAUDE_BIN: bgClaudeStub(stubs),
    STUB_PID: String(session.pid),
    RISA_JOB_POLL_MS: "50",
    RISA_SIGNAL: "off",
  };
  const jobs = jobsIn(env.RISA_JOBS_DIR);
  onTestFinished(() => {
    for (const r of readRecords(jobs))
      for (const pid of [r.pid && -r.pid, r.runnerPid])
        try {
          if (pid) process.kill(pid, "SIGKILL");
        } catch {
          // fallback: it has ended already
        }
  });
  const real = defaultDeps({ env, mainDir: deps.mainDir });
  const { agent: _agent, sideLive: _sideLive, run, ...rest } = deps;
  return {
    deps: {
      ...rest,
      env,
      job: real.job,
      run: (args: string[], opts?: { cwd?: string }) =>
        args[0] === "job" ? real.run(args, opts) : run(args, opts),
    },
    /** Leaves job ID's result, as its session's Stop hook does. */
    answer(id: string, text: string) {
      writeFileSync(resultPath(jobs, id), JSON.stringify({ text: `Job result: ${id}\n${text}` }));
    },
    record: (id: string) => readRecords(jobs).find((r: { id: string }) => r.id === id),
    wait: (id: string) => real.run(["job", "wait", id]),
  };
}
