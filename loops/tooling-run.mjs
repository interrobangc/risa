// tooling-run.mjs: how check-tooling.mjs runs Vitest (RISA-2396, RISA-2407): the
// command's output passed on as it comes and kept, and a run whose files are done
// ended whatever it leaves behind, its JSON report given time to land first.
// Moved out of check-tooling.mjs, past its line limit, whole.
// Also what a run's output says: an unhandled error, and the files that only timed out
// (checks/timed-out.ts's parser too). A .mjs, since check-hook.sh reaches it from a
// project's node_modules copy, where Node strips no types.
// And the Node entry to lease.sh's leases, takeLease (checks/lease.ts re-exports it), here
// for check-tooling.mjs's lease taken again (RISA-3674), for the same reason.
// And the quick check's import-load (loadModules, RISA-1797; `node tooling-run.mjs --load
// FILE…`), which check-hook.sh starts, for the same reason.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./shared/is-main.mjs";

/**
 * Whether a Vitest run's output reports an unhandled error: only the runner's own
 * report line (`Vitest caught N unhandled error(s) during the test run`, or a
 * collection's `There were unhandled errors during test collection`), at a line's
 * start, colours stripped, so a test's title that says "unhandled error" (a `✓`
 * line, its file and describe first) never counts. The core's copy of the
 * project's check-failed.mjs's.
 * @param {string} text
 * @returns {boolean}
 */
export function unhandledError(text) {
  // eslint-disable-next-line no-control-regex -- the colour codes themselves
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  return /^(Vitest caught \d+ unhandled errors? during the test run|There were unhandled errors during test collection)/m.test(
    plain,
  );
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
/** Vitest's own limit on a test or a hook, as its error's first line. */
const TIMED_OUT = /^(?:Error: )?(?:Test|Hook) timed out in \d+ms\b/;
const FAIL = /^\s*FAIL\s+(.+)$/;
const SUMMARY = /^\s*Test Files\s+(?:(\d+) failed)?/;
/** Stdout's lines, which the check's two tees may set among stderr's failures. */
const STDOUT = /^\s*(?:Test Files|Tests|Start at|Duration)\s{2}|^Vitest: \d+ of \d+ test files done/;

/**
 * A FAIL line's file: `[|project| ]<file> > <test>`, or `<file> [ <file> ]` for a whole file.
 * @param {string} text
 */
const fileOf = (text) =>
  text
    .split(/ > | \[ /)[0]
    .trim()
    .split(/\s+/)
    .at(-1) ?? "";

/**
 * A Vitest run's failed files, and those of them that only timed out (RISA-3217), sorted,
 * from its printed output; null when `out` can't be judged: not exactly one Vitest summary,
 * an unhandled error, or failures that don't add up to the summary's count (a test printing
 * a FAIL line of its own, a file failing in two projects). Pure.
 * @param {string} out
 * @returns {{ failed: string[], timedOut: string[] } | null}
 */
export function vitestTimeouts(out) {
  const lines = out.replace(ANSI, "").split(/\r?\n/);
  const summaries = lines.flatMap((l) => {
    const m = SUMMARY.exec(l);
    return m ? [Number(m[1] ?? 0)] : [];
  });
  if (summaries.length !== 1 || unhandledError(out)) return null;
  /** @type {Set<string>} */
  const failed = new Set();
  /** @type {Set<string>} */
  const other = new Set();
  // One error's FAIL lines come together (Vitest merges identical errors), then the error.
  /** @type {string[]} */
  let open = [];
  for (const l of lines) {
    if (!l.trim() || STDOUT.test(l)) continue;
    const m = FAIL.exec(l);
    if (m) {
      const file = fileOf(m[1]);
      failed.add(file);
      open.push(file);
    } else {
      if (!TIMED_OUT.test(l)) for (const f of open) other.add(f);
      open = [];
    }
  }
  for (const f of open) other.add(f);
  if (failed.size !== summaries[0]) return null;
  const sorted = [...failed].sort();
  return { failed: sorted, timedOut: sorted.filter((f) => !other.has(f)) };
}

/**
 * Every file a FAIL line names in `out`, sorted, once each, for an output vitestTimeouts
 * can't judge (a full check's several Vitest runs, an unhandled error; RISA-2173): a
 * list to triage from, not a count to trust. Pure.
 * @param {string} out
 * @returns {string[]}
 */
export function vitestFailedFiles(out) {
  const files = new Set();
  for (const l of out.replace(ANSI, "").split(/\r?\n/)) {
    const m = FAIL.exec(l);
    const file = m && fileOf(m[1]);
    if (file) files.add(file);
  }
  return [...files].sort();
}

/**
 * Vitest's progress reporter (test-progress.mjs), named beside the step's own reporters,
 * which replace the config's: without it a long tooling run printed no files-done line,
 * and a stopped check named the unit step's last one as the tooling step's (RISA-2396).
 */
export const PROGRESS = fileURLToPath(new URL("./test-support/test-progress.mjs", import.meta.url));
/** Vitest's progress line (test-progress.mjs) once every file is done: `Vitest: 2 of 2 test files done`. */
const ALL_DONE = /^Vitest: (\d+) of \1 test files done/m;
/** The seconds a Vitest run that is done may stay quiet or hold its pipes (RISA_TOOLING_DONE_GRACE, 15). */
const doneGrace = () => {
  const s = Number(process.env.RISA_TOOLING_DONE_GRACE);
  return Number.isFinite(s) && s >= 0 ? s : 15;
};
/**
 * How many graces a run whose files are all done but whose JSON report isn't written
 * yet waits for it (RISA-2407): under load the reporter writes late, and a stop before
 * it read a passing run as red.
 */
const REPORT_WAIT = 4;

/** @param {number} pid → it and every process under it, by `pgrep -P`. */
const processTree = (pid) => {
  const kids = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((p) => /^\d+$/.test(p))
    .flatMap((p) => processTree(Number(p)));
  return [pid, ...kids];
};

/**
 * Runs a command in `cwd`, its output passed on as it comes and kept. A run that is
 * done ends whatever it leaves behind (RISA-2396): one that exited while a process it
 * started still holds its output pipes ends with its own exit code after `grace`
 * seconds; one whose JSON `report` is written but that neither exits nor prints for
 * `grace` is stopped, with everything under it, and ends with the report's result.
 * One whose progress line names every file but whose report isn't written yet waits
 * for it up to REPORT_WAIT graces of quiet (RISA-2407), then is stopped the same way:
 * with no report to read, it ends 1, never a pass.
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ report?: string, grace?: number }} [opts]
 * @returns {Promise<{ code: number, out: string }>}
 */
export const streamed = (cmd, args, cwd, env = process.env, { report = "", grace = doneGrace() } = {}) =>
  new Promise((done) => {
    let out = "";
    let heard = Date.now();
    /** @type {number | null} */
    let exited = null;
    let exitedAt = 0;
    let ended = false;
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const end = (/** @type {number} */ code) => {
      if (ended) return;
      ended = true;
      clearInterval(watch);
      child.stdout.destroy();
      child.stderr.destroy();
      done({ code, out });
    };
    child.stdout.on("data", (b) => {
      out += b;
      heard = Date.now();
      process.stdout.write(b);
    });
    child.stderr.on("data", (b) => {
      out += b;
      heard = Date.now();
      process.stderr.write(b);
    });
    child.on("error", (e) => {
      process.stderr.write(`${e.message}\n`);
      end(127);
    });
    child.on("exit", (code, signal) => {
      exited = code ?? (signal ? 128 : 1);
      exitedAt = Date.now();
    });
    child.on("close", (code, signal) => end(code ?? (signal ? 128 : 1)));
    const ms = grace * 1000;
    const watch = setInterval(() => {
      const t = Date.now();
      if (exited !== null) {
        if (t - exitedAt > ms) end(exited);
        return;
      }
      const quiet = t - heard;
      if (quiet <= ms) return;
      const written = Boolean(report) && existsSync(report);
      if (!written && !(ALL_DONE.test(out) && quiet > ms * REPORT_WAIT)) return;
      const pids = child.pid ? processTree(child.pid) : [];
      for (const p of pids) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone already
        }
      }
      // Read after the kill: a report its reporter finished meanwhile counts.
      let code = 1;
      try {
        code = JSON.parse(readFileSync(report, "utf8")).success === true ? 0 : 1;
      } catch {
        // no report to read: the files' result is unknown, so the run fails
      }
      // The report's success ignores unhandled errors, which fail a run that ends.
      if (unhandledError(out)) code = 1;
      const waited = written ? grace : grace * REPORT_WAIT;
      console.log(
        `${cmd.split("/").at(-1)}: every test file was done but the run hadn't ended after ${waited}s of quiet, so it was stopped; ${written ? "its files' result stands" : "it wrote no report"} (exit ${code})`,
      );
      end(code);
    }, 250);
  });

export const LEASE_SH = fileURLToPath(new URL("./lease.sh", import.meta.url));

/**
 * Take a KIND lease (browser, check, …) through a `lease.sh hold` child, which releases it
 * when `release()` is called, when this process exits (its stdin closes), or when this
 * process's pid is gone, so even a SIGKILL frees it. It waits while every lease of the kind
 * is taken and rejects if lease.sh gives up (exit 75). stderr is lease.sh's, inherited (the
 * default) or piped: read for the child's whole life and put on a rejection's error as
 * `stderr`. The env (default process.env) sets the limits and directories, as for lease.sh;
 * with RISA_LEASES=off it takes nothing and resolves at once.
 * @param {string} kind
 * @param {{ label?: string, wait?: number, env?: NodeJS.ProcessEnv, stderr?: "inherit" | "pipe" }} [options]
 * @returns {Promise<{ n: number, path: string | null, release: () => Promise<void> }>}
 */
export function takeLease(kind, { label, wait, env = process.env, stderr = "inherit" } = {}) {
  if (env.RISA_LEASES === "off") return Promise.resolve({ n: 0, path: null, release: async () => {} });
  const args = [
    LEASE_SH,
    "hold",
    kind,
    "--label",
    label ?? `node ${process.pid}`,
    "--watch",
    String(process.pid),
  ];
  if (wait != null) args.push("--wait", String(wait));
  const child = spawn("bash", args, { env, stdio: ["pipe", "pipe", stderr] });
  let err = "";
  // Read for the child's whole life, so a full pipe never blocks lease.sh.
  if (child.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (/** @type {string} */ chunk) => (err += chunk));
  }
  let exited = false;
  /** @type {Promise<undefined>} */
  const gone = new Promise((resolve) => child.once("exit", () => resolve(undefined)));
  void gone.then(() => (exited = true));
  const release = async () => {
    if (exited) return;
    child.stdin.end();
    await gone;
  };
  return new Promise((resolve, reject) => {
    let out = "";
    let done = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (/** @type {string} */ chunk) => {
      out += chunk;
      const m = /^lease (\d+) (.+)$/m.exec(out);
      if (m && !done) {
        done = true;
        resolve({ n: Number(m[1]), path: m[2] === "(off)" ? null : m[2], release });
      }
    });
    child.once("close", (code, signal) => {
      if (done) return;
      done = true;
      // Its pid goes with it: lease.sh has exited by now, leaving nothing running (RISA-1278).
      reject(
        Object.assign(new Error(`no ${kind} lease: lease.sh exited with ${code ?? signal}`), {
          pid: child.pid,
          ...(child.stderr ? { stderr: err } : {}),
        }),
      );
    });
    child.once("error", (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

/** The seconds the import-load's child may take to load them all. */
const LOAD_LIMIT = 60;

/**
 * The import-load's child: each file imported in turn; each failure written to fd 3 at once,
 * a JSON line, and a closing `{"done":true}` line once all are imported, so a later module's
 * `process.exit` keeps the failures before it (RISA-3738).
 */
const LOAD_CHILD = `
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";
for (const file of JSON.parse(process.env.RISA_LOAD_MODULES)) {
  try { await import(pathToFileURL(file).href); }
  catch (e) { writeSync(3, JSON.stringify({ file, name: e?.name ?? "Error", message: String(e?.message ?? e).split("\\n")[0] }) + "\\n"); }
}
writeSync(3, '{"done":true}\\n');
process.exit(0);
`;

/**
 * Whether PATH, a changed file, is a module to import-load, by its name alone: JavaScript or
 * TypeScript, not a test, a declaration or a fixture.
 * @param {string} path
 */
export function loadKind(path) {
  if (!/\.(?:mjs|js|mts|ts)$/.test(path) || /\.d\.m?ts$/.test(path)) return false;
  return !/\.(?:test|spec|scratch)\.|(?:^|\/)(?:node_modules|fixtures?|[^/]*-fixtures?|fixture-[^/]*)\//.test(
    path,
  );
}

/** @typedef {{ file: string, name: string, message: string }} LoadFailure */
/** @typedef {{ cycles: string[], notes: string[] }} Loaded */

/**
 * The import-load's outcome judged: a TDZ ReferenceError at load is a cycle's (a binding
 * read before its module ran: "Cannot access 'x' before initialization"; any other
 * ReferenceError, a browser global as `window`, only a note), and so is exit 13 (a top-level await that never settles); anything
 * else, a timeout too, only a note. A child that ended before its report's last line (a
 * module calling `process.exit`, a crash; not a timeout) with failures already reported fails
 * the load (RISA-3738); with none, only a note. Pure.
 * @param {{ status: number | null, signal: string | null, stderr: string, failed: LoadFailure[], done: boolean }} r
 * @returns {Loaded}
 */
export function judgeLoad(r) {
  /** @type {string[]} */
  const cycles = [];
  /** @type {string[]} */
  const notes = [];
  if (r.status === 13) {
    const at = /unsettled top-level await at (\S+)/.exec(r.stderr)?.[1];
    cycles.push(`a top-level await never settled${at ? ` (${at})` : ""}: an import cycle waiting on itself`);
  } else if (!r.done) {
    if (r.signal) notes.push(`the import-load passed ${LOAD_LIMIT}s and was stopped`);
    else if (r.failed.length)
      cycles.push(
        `the import-load ended early (exit ${r.status}) after ${r.failed.length} module(s) failed to load`,
      );
    else notes.push(`the import-load ended before its last module (exit ${r.status})`);
  }
  for (const f of r.failed) {
    if (f.name === "ReferenceError" && /before initialization/.test(f.message))
      cycles.push(`${f.file}: ${f.name}: ${f.message}`);
    else notes.push(`${f.file} didn't load (${f.name}: ${f.message}), which no cycle explains`);
  }
  return { cycles, notes };
}

/**
 * The quick check's import-load (RISA-1797): FILES (changed, relative to TOP) that are
 * modules (loadKind, an `export` line) imported one after another in one child Node process
 * from TOP, running no test, so a new import cycle that throws at load fails a check whose
 * tests never import the module. Any other load failure (a path alias, TypeScript Node can't
 * strip, a missing package) is only noted: a project's own check judges it. The child exits
 * once the imports are done, so an open handle never holds it.
 * @param {string[]} files @param {string} top
 * @returns {Loaded}
 */
export function loadModules(files, top) {
  const paths = files.filter((f) => {
    const abs = resolve(top, f);
    return loadKind(f) && existsSync(abs) && /^\s*export\b/m.test(readFileSync(abs, "utf8"));
  });
  if (!paths.length) return { cycles: [], notes: [] };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", LOAD_CHILD], {
    cwd: top,
    encoding: "utf8",
    timeout: LOAD_LIMIT * 1000,
    stdio: ["ignore", "ignore", "pipe", "pipe"],
    env: { ...process.env, RISA_LOAD_MODULES: JSON.stringify(paths.map((f) => resolve(top, f))) },
  });
  /** @type {LoadFailure[]} */
  const failed = [];
  let done = false;
  for (const line of String(r.output?.[3] ?? "").split("\n")) {
    if (!line.trim()) continue;
    /** @type {LoadFailure & { done?: boolean }} */
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // fallback: a line cut short as the child died, which the missing done line names
      continue;
    }
    if (entry.done) done = true;
    else failed.push({ ...entry, file: paths.find((p) => resolve(top, p) === entry.file) ?? entry.file });
  }
  return judgeLoad({ status: r.status, signal: r.signal, stderr: r.stderr ?? "", failed, done });
}

// CLI: node tooling-run.mjs --load FILE…   from the checkout's top (check-hook.sh's static
// step); exit 0, or 4 when a module failed to load as a cycle does, naming it.
if (isMain(import.meta.url) && process.argv[2] === "--load") {
  const { cycles, notes } = loadModules(process.argv.slice(3), process.cwd());
  for (const n of notes) console.log(`Import-load: ${n}.`);
  if (cycles.length) {
    console.error("A changed module failed to load as an import cycle does (RISA-1797):");
    for (const c of cycles) console.error(`  ${c}`);
    process.exit(4);
  }
}
