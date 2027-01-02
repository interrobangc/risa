// session-start.ts: session.sh's start answers in one Node start (RISA-3588). Each of
// session.sh's read-only questions was a Node process of its own (about nine a start, near 1 s
// of CPU); this one takes the start claim first, then answers every question asked, each into
// files of its own under OUT, so session.sh applies them in its old order, with its old
// refusals, and a step that never answers is named by the files it never wrote.
//
//   node session-start.ts --out <dir> --claim <name> <pid> [--alone start|rotation] [--begun <ms>]
//     [--release <package.json>] [--cli <program>]
//     --how plain|terminal|background|resume --kind <kind> --role <role> [--interactive true|false]
//     --main <dir> --project <name> -- <the session's words…>
//
// Per step, in this order: node (this Node's version; under 24 nothing else runs), claim
// (start-claim.ts claimPending, with the wrapper's own begin in ms when --begun gives it, RISA-1973:
// exit 3 refused, its pid or why; a refusal or failure ends the run), words (its program's reading of them: the
// model, the remote-control name, the conversation's id, a fresh one for a hotfix that names none,
// whether it goes on with one, their permission mode, and their prompt's mark (prompt-mark.ts), a line each), release (package.json's version, empty when unreadable),
// permission-mode (the words' own, else machine.ts's; empty for a program that takes none; 2: the config didn't
// load), version (the program's own answer: too old, or what kept it from being asked), seat (a session that sits in
// one alone: seat-start.ts, its launch's id; 1, why it may not start here), launch (below, its answer
// the command the record names; 2 on a failure) and session-names
// (session-names.ts startNamed: the display name, then the persona). Each writes <step>.out (its
// answer), <step>.err (its failure's words, also on stderr) and last <step>.code ("<exit> <ms>"); a
// step that fails ends the run, but for the names, the last. The step modules load on use, after the
// claim. Exit 0 once the steps ran.
//
// The launch step is the program's answer (launch-facts.ts, the adapter's `terminal`), in two files each
// ending its words with a NUL: `env`, what the session's environment changes of this one (`NAME=value`,
// or a bare `NAME` to unset), and for a terminal `args`, its command line. The names step writes `args`
// again under the name it drew, so names that never answer leave the plain one (RISA-1963).
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import type { LaunchWords } from "../providers/door.ts";
import { isSessionSeat } from "../fleet/door.ts";
import { OPEN_LAUNCH_VAR, SEAT_LAUNCH_VAR } from "../store/seat-launch.ts";
import { promptMark } from "./prompt-mark.ts";

type Answer = { code: number; out?: string; err?: string };
type Step = { step: string; run: () => Answer | Promise<Answer> };

const MIN_NODE = 24;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const HOWS = ["plain", "terminal", "background", "resume"];

type Opts = { [flag: string]: string | undefined } & { "--out": string; "--claim": string; "--how": string };

/** ARGV's options, `--claim`'s pid apart as `pid`, and the words after `--`. */
export function parseArgs(argv: string[]): { opts: Opts; pid: string; words: string[] } {
  const takes =
    "--out --claim --alone --begun --release --cli --how --kind --role --interactive --main --project";
  const opts: Record<string, string | undefined> = {};
  const dash = argv.indexOf("--");
  const own = dash < 0 ? argv : argv.slice(0, dash);
  let pid = "";
  for (let i = 0; i < own.length;) {
    const flag = own[i++] as string;
    if (!takes.split(" ").includes(flag) || i >= own.length)
      throw new Error(`session-start: bad option ${flag}`);
    opts[flag] = own[i++];
    if (flag === "--claim") pid = own[i++] ?? "";
  }
  if (!opts["--out"] || !opts["--claim"] || !HOWS.includes(opts["--how"] ?? ""))
    throw new Error(`session-start: --out, --claim and --how ${HOWS.join("|")} are needed`);
  return { opts: opts as Opts, pid, words: dash < 0 ? [] : argv.slice(dash + 1) };
}

/** ITEMS written whole to FILE, each ended by a NUL. */
function writeWords(file: string, items: string[]) {
  writeFileSync(`${file}.new`, items.map((w) => `${w}\0`).join(""));
  renameSync(`${file}.new`, file);
}

/** What TO changes of FROM: `NAME=value`, or a bare `NAME` it lacks. Pure. */
export const envChanges = (from: NodeJS.ProcessEnv, to: NodeJS.ProcessEnv): string[] => [
  ...Object.keys(from).filter((k) => to[k] === undefined),
  ...Object.entries(to).flatMap(([k, v]) => (v !== undefined && v !== from[k] ? [`${k}=${v}`] : [])),
];

/** The steps OPTS asks for, in session.sh's order. */
function stepsOf({ opts, pid: p, words: given }: ReturnType<typeof parseArgs>): Step[] {
  const steps: Step[] = [];
  const out = opts["--out"];
  const name = opts["--claim"];
  const how = opts["--how"];
  const { "--kind": kind = "", "--role": role = "", "--main": main = "", "--project": project = "" } = opts;
  const interactive = opts["--interactive"] === "true";
  const alone = opts["--alone"];
  const begunWord = opts["--begun"];
  steps.push({
    step: "claim",
    run: async () => {
      const { claimPending, releasePending } = await import("./start-claim.ts");
      const { defaultDir } = await import("./record.ts");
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
          undefined,
          undefined,
          process.cwd(),
        );
        if ("held" in got)
          return {
            code: 3,
            out: alone ? (got.why ?? `${name} is already starting (pid ${got.held})`) : String(got.held),
          };
        // Asked with the claim held, which that removal looks for (removal-hold.ts).
        const { removalBars } = await import("./removal-hold.ts");
        const going = removalBars(defaultDir(), name, process.cwd(), process.env.RISA_ROTATES);
        if (going) releasePending(defaultDir(), name, pid);
        return going ? { code: alone ? 3 : 1, out: going } : { code: 0 };
      } catch (e) {
        // The claim's words go to session.sh's own refusal line, not to stderr.
        return { code: 1, out: message(e) };
      }
    },
  });
  // Loaded after the claim, as every step's module.
  const programOf = async () => (await import("../providers/door.ts")).adapterFor(opts["--cli"]);
  let words: LaunchWords = { others: [] };
  if (how !== "plain" && how !== "resume")
    steps.push({
      step: "words",
      run: async () => {
        words = (await programOf()).words(given);
        const c = words.conversation;
        // A fresh hotfix's conversation is given an id, kept so a reopen goes on with that one (RISA-1186). In
        // the background the program picks it, and the record keeps the row's (RISA-3012).
        const fresh = kind === "hotfix" && how === "terminal" && !c && !words.copy;
        if (fresh) words.conversation = { id: randomUUID() };
        const now = words.conversation;
        const id =
          kind !== "hotfix" || how !== "terminal" || !now
            ? ""
            : "id" in now
              ? now.id
              : (!words.copy && "resume" in now && now.resume) || words.id || "";
        return {
          code: 0,
          out: [
            words.model,
            words.remote,
            id,
            c && !("id" in c) ? "goes-on" : "",
            words.permissionMode,
            promptMark(words.prompt),
          ].join("\n"),
        };
      },
    });
  const pkg = opts["--release"];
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
  if (how === "terminal" || how === "background")
    steps.push({
      step: "permission-mode",
      run: async () => {
        if (words.permissionMode) return { code: 0, out: words.permissionMode };
        if (!(await programOf()).can.permissionMode) return { code: 0 };
        const { loadMachineConfig, permissionModeOf, MachineConfigError } =
          await import("../config/machine.ts");
        try {
          words.permissionMode = permissionModeOf(loadMachineConfig());
          return { code: 0, out: words.permissionMode };
        } catch (e) {
          if (e instanceof MachineConfigError)
            return { code: 2, err: `machine config: ${e.problems.join("; ")}` };
          throw e;
        }
      },
    });
  if (how === "terminal" || how === "background")
    steps.push({
      step: "version",
      run: async () => {
        const { problem, skipped } = (await programOf()).version();
        return problem ? { code: 1, err: problem } : { code: 0, out: skipped };
      },
    });
  // A session that sits in a seat on the hub (the coordinator, the tender, the main backlog chat) has it before it
  // opens, and is refused here where another machine has it: the launch's id, for its record and its environment.
  let launchId = "";
  if (isSessionSeat(name))
    steps.push({
      step: "seat",
      run: async () => {
        const { seatFor } = await import("./seat-start.ts");
        const got = seatFor(name, { resume: how === "resume" });
        // Its words go to session.sh's own refusal line, as the claim's do.
        if ("why" in got) return { code: 1, out: got.why };
        launchId = got.launch;
        return { code: 0, out: launchId };
      },
    });
  // The launch step's command line, the name a person sees still to be filled in where SHOWN stands.
  let args: string[] = [];
  const SHOWN = randomUUID();
  const writeArgs = (display: string) =>
    writeWords(
      join(out, "args"),
      args.map((w) => (w === SHOWN ? display : w)),
    );
  steps.push({
    step: "launch",
    run: async () => {
      const { SESSION_ENV, followLock, launchOf, onAccount } = await import("./launch-facts.ts");
      const { withoutSession } = await import("../providers/door.ts");
      const { defaultDir } = await import("./record.ts");
      const program = await programOf();
      // Nor the session it was started from (RISA-1187), nor what that one's hooks go by.
      const env = withoutSession(process.env);
      for (const k of SESSION_ENV) delete env[k];
      const c = words.conversation;
      const fresh = (how === "terminal" || how === "background") && (!c || "id" in c);
      try {
        if (fresh) followLock(kind, main, name, defaultDir(), env);
        if (how === "plain") {
          // Who it is, for risa's own commands; the hooks' variables are a program's.
          writeWords(
            join(out, "env"),
            envChanges(process.env, {
              ...env,
              RISA_SESSION_NAME: name,
              ...(launchId && { [SEAT_LAUNCH_VAR]: launchId }),
            }),
          );
        } else if (how === "terminal") {
          const asked = launchOf({
            name,
            kind,
            role,
            interactive,
            cli: program.id,
            background: false,
            words,
            display: SHOWN,
            launchId,
            sessions: defaultDir(),
            main,
            cwd: process.cwd(),
            env,
          });
          const got = program.terminal(asked);
          args = got.args;
          writeArgs(`${words.remote} (${project})`);
          writeWords(join(out, "env"), envChanges(process.env, got.env));
        } else
          writeWords(
            join(out, "env"),
            envChanges(process.env, {
              ...onAccount(env, kind, main, name),
              ...(launchId && { [OPEN_LAUNCH_VAR]: launchId }),
            }),
          );
        return { code: 0, out: how === "plain" ? "" : program.command(how !== "terminal") };
      } catch (e) {
        return { code: 2, err: `launch: ${message(e)}` };
      }
    },
  });
  if (how !== "plain" && how !== "resume")
    steps.push({
      step: "session-names",
      run: async () => {
        if (!words.remote) return { code: 0 };
        const { startNamed } = await import("./session-names.ts");
        const named = await startNamed({ name, kind, remote: words.remote, project, role, interactive });
        if (args.length) writeArgs(named.display);
        return { code: 0, out: `${named.display}\n${named.persona}` };
      },
    });
  return steps;
}

/** Runs the steps ARGV asks for, writing each one's answer under --out; the exit code. */
export async function run(argv: string[]): Promise<number> {
  let asked: ReturnType<typeof parseArgs>;
  try {
    asked = parseArgs(argv);
  } catch (e) {
    console.error(message(e));
    return 2;
  }
  const out = asked.opts["--out"];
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
  for (const { step, run: answer } of stepsOf(asked)) {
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
