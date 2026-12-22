// session-start.ts: session.sh's start answers in one Node start (RISA-3588). Each of
// session.sh's read-only questions was a Node process of its own (about nine a start, near 1 s
// of CPU); this one takes the start claim first, then answers every question asked, each into
// files of its own under OUT, so session.sh applies them in its old order, with its old
// refusals, and a step that never answers is named by the files it never wrote.
//
//   node session-start.ts --out <dir> --claim <name> <pid> [--alone start|rotation] [--begun <ms>]
//     [--session-id] [--release <package.json>] [--mode] [--claude-version <bin>] [--agents]
//     [--claude-session <kind> <main> <session> <dir>]
//     [--names <name> <kind> <remote> <project> <role>]
//
// Per step, in this order: node (this Node's version; under 24 nothing else runs), claim
// (sessions.ts claimPending, with the wrapper's own begin in ms when --begun gives it, RISA-1973:
// exit 3 refused, its pid or why; a refusal or failure ends the run), session-id (a fresh UUID), release (package.json's version, empty when unreadable),
// permission-mode (machine.ts; 2: the config didn't load), claude-version (BIN --version
// against skeptic-agents.ts's minimum), agents (the skeptic definitions as JSON),
// claude-session (session-settings.ts sessionLines; 2 on a failure) and session-names
// (session-names.ts startNamed: the display name, then the persona). Each writes
// <step>.out (its answer), <step>.err (its failure's words, also on stderr) and last
// <step>.code ("<exit> <ms>"); a step that fails ends the run, but for the names, the last.
// The step modules load on use, after the claim. Exit 0 once the steps ran.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";

type Answer = { code: number; out?: string; err?: string };
type Step = { step: string; run: () => Answer | Promise<Answer> };

const MIN_NODE = 24;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The options in ARGV: each flag and the words it takes. */
export function parseArgs(argv: string[]): Map<string, string[]> {
  const takes: Record<string, number> = {
    "--out": 1,
    "--claim": 2,
    "--alone": 1,
    "--begun": 1,
    "--session-id": 0,
    "--release": 1,
    "--mode": 0,
    "--claude-version": 1,
    "--agents": 0,
    "--claude-session": 4,
    "--names": 5,
  };
  const opts = new Map<string, string[]>();
  for (let i = 0; i < argv.length;) {
    const flag = argv[i] ?? "";
    const n = takes[flag];
    // A flag's last word must be in ARGV (one taking none always is).
    if (n === undefined || i + n >= argv.length + (n === 0 ? 1 : 0))
      throw new Error(`session-start: bad option ${flag}`);
    opts.set(flag, argv.slice(i + 1, i + 1 + n));
    i += 1 + n;
  }
  if (!opts.get("--out")?.[0] || !opts.get("--claim"))
    throw new Error("session-start: --out and --claim are needed");
  return opts;
}

/** The steps OPTS asks for, in session.sh's order. */
function stepsOf(opts: Map<string, string[]>): Step[] {
  const steps: Step[] = [];
  const [name = "", p = ""] = opts.get("--claim") ?? [];
  const alone = opts.get("--alone")?.[0];
  const begunWord = opts.get("--begun")?.[0];
  steps.push({
    step: "claim",
    run: async () => {
      const { claimPending, defaultDir } = await import("./sessions.ts");
      const pid = Number(p);
      if (!Number.isInteger(pid) || pid <= 0) return { code: 2, out: `bad pid ${p}` };
      if (begunWord !== undefined && !/^\d+$/.test(begunWord))
        return { code: 2, out: `bad begin ${begunWord}` };
      try {
        const got = claimPending(
          defaultDir(),
          name,
          pid,
          undefined,
          Date.now(),
          alone as "start" | "rotation" | undefined,
          begunWord === undefined ? undefined : Number(begunWord),
        );
        if ("held" in got)
          return {
            code: 3,
            out: alone ? (got.why ?? `${name} is already starting (pid ${got.held})`) : String(got.held),
          };
        return { code: 0 };
      } catch (e) {
        // The claim's words go to session.sh's own refusal line, not to stderr.
        return { code: 1, out: message(e) };
      }
    },
  });
  if (opts.has("--session-id"))
    steps.push({ step: "session-id", run: () => ({ code: 0, out: randomUUID() }) });
  const pkg = opts.get("--release")?.[0];
  if (pkg)
    steps.push({
      step: "release",
      run: () => {
        try {
          const version: unknown = JSON.parse(readFileSync(pkg, "utf8")).version;
          return { code: 0, out: typeof version === "string" ? version : "" };
        } catch {
          // An unreadable package.json leaves the record's release empty, as session.sh says.
          return { code: 0, out: "" };
        }
      },
    });
  if (opts.has("--mode"))
    steps.push({
      step: "permission-mode",
      run: async () => {
        const { loadMachineConfig, permissionModeOf, MachineConfigError } =
          await import("../config/machine.ts");
        try {
          return { code: 0, out: permissionModeOf(loadMachineConfig()) };
        } catch (e) {
          if (e instanceof MachineConfigError)
            return { code: 2, err: `machine config: ${e.problems.join("; ")}` };
          throw e;
        }
      },
    });
  const bin = opts.get("--claude-version")?.[0];
  if (bin)
    steps.push({
      step: "claude-version",
      run: async () => {
        const r = spawnSync(bin, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        const line = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
        if (r.status !== 0)
          return { code: 1, err: `${bin} --version failed: ${line || (r.error?.message ?? "")}` };
        const { MIN_CLAUDE, claudeVersionOk } = await import("../asks/skeptic-agents.ts");
        if (claudeVersionOk(line)) return { code: 0 };
        const found = /(\d+)\.(\d+)\.(\d+)/.exec(line)?.slice(1).join(".") ?? `no version in "${line}"`;
        return { code: 1, err: `Claude Code is too old: found ${found}, Risa needs ${MIN_CLAUDE} or later` };
      },
    });
  if (opts.has("--agents"))
    steps.push({
      step: "agents",
      run: async () => {
        const { skepticAgents } = await import("../asks/skeptic-agents.ts");
        return { code: 0, out: JSON.stringify(skepticAgents()) };
      },
    });
  const host = opts.get("--claude-session");
  if (host)
    steps.push({
      step: "claude-session",
      run: async () => {
        const [kind = "", main = "", session = "", dir = ""] = host;
        const { sessionLines } = await import("./session-settings.ts");
        try {
          return { code: 0, out: sessionLines(kind, main, process.env, session || null, dir || null) };
        } catch (e) {
          return { code: 2, err: `host: ${message(e)}` };
        }
      },
    });
  const names = opts.get("--names");
  if (names)
    steps.push({
      step: "session-names",
      run: async () => {
        const [n = "", kind = "", remote = "", project = "", role = ""] = names;
        const { startNamed } = await import("./session-names.ts");
        const named = await startNamed({ name: n, kind, remote, project, role });
        return { code: 0, out: `${named.display}\n${named.persona}` };
      },
    });
  return steps;
}

/** Runs the steps ARGV asks for, writing each one's answer under --out; the exit code. */
export async function run(argv: string[]): Promise<number> {
  let opts: Map<string, string[]>;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(message(e));
    return 2;
  }
  const out = opts.get("--out")?.[0] ?? "";
  const write = (step: string, a: Answer, ms: number) => {
    writeFileSync(join(out, `${step}.out`), a.out ?? "");
    writeFileSync(join(out, `${step}.err`), a.err ?? "");
    if (a.err) console.error(a.err);
    // Last: a step with no code file never answered.
    writeFileSync(join(out, `${step}.code`), `${a.code} ${ms}`);
  };
  const major = Number(process.versions.node.split(".")[0]);
  write("node", { code: major >= MIN_NODE ? 0 : 1, out: process.version }, 0);
  if (major < MIN_NODE) return 0;
  for (const { step, run: answer } of stepsOf(opts)) {
    const t0 = performance.now();
    let a: Answer;
    try {
      a = await answer();
    } catch (e) {
      a = { code: 1, err: message(e) };
    }
    write(step, a, Math.round(performance.now() - t0));
    if (a.code !== 0 && step !== "session-names") break;
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
