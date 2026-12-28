// A Codex driver for a test (providers/codex/driver.ts), run on the fake app-server as `codex` on PATH, alone or with a
// stand-in companion that keeps what it is told and says what the test has it say.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { driverRequest } from "../providers/codex/control.ts";
import { readDriverState } from "../providers/codex/files.ts";
import { codexShim, fakeRecord } from "./fake-codex-app-server.ts";
import { scaledWait } from "./test-limits.mjs";
import { spawnGroup, testTempDir } from "./test-temp.mjs";

const DRIVER = fileURLToPath(new URL("../providers/codex/driver.ts", import.meta.url));

// Sized from solo runs at a load of 12-15 on 16 cores (RISA-4359): a driver's start (node loading the driver, then
// the fake) takes ~3 s of it, a case with one start 2.5-8 s, the relaunching case three starts, 12 s. A parallel run
// slows each start several times, so a wait, an ask and a case get room over those, scaled for the load; a wait's
// bound stays under its case's, so a condition that never comes fails naming itself.
export const WAIT_MS = 20_000;

/** A driver on the fake with CUES (the fake's script lines) and SPEC's fields over the defaults. */
export function start(cues: object[] = [], spec: Record<string, any> = {}) {
  // A short dir: the control socket's path must stay under SOCKET_PATH_MAX.
  const dir = testTempDir("cd-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  codexShim(bin);
  const record = join(dir, "record.jsonl");
  const script = join(dir, "script.jsonl");
  const cue = (lines: object[]) =>
    writeFileSync(script, lines.map((c) => JSON.stringify(c)).join("\n") + "\n");
  cue(cues);
  const full = {
    session: "slice-fable-1",
    cwd: dir,
    model: "gpt-fake",
    prompt: "build the slice",
    hookArgs: ["-c", "hooks={ Stop = [] }", "--dangerously-bypass-hook-trust"],
    writable: [join(dir, "outbox"), join(dir, "loops")],
    log: join(dir, "session.log"),
    state: join(dir, "state.json"),
    socket: join(dir, "d.sock"),
    ...spec,
    env: { FAKE_CODEX_RECORD: record, FAKE_CODEX_SCRIPT: script, ...spec.env },
  };
  const specFile = join(dir, "spec.json");
  writeFileSync(specFile, JSON.stringify(full));
  // No sessions dir from the test's own env: the spec's env alone places the driver's readings.
  const { RISA_SESSIONS_DIR: _, ...env } = process.env;
  // The latest run: a wait on the driver fails at once, naming the socket, when that run has exited (RISA-4384).
  let current: any;
  const run = () => {
    const child = spawnGroup(process.execPath, [DRIVER, specFile], {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...env, PATH: bin + delimiter + process.env.PATH },
    });
    const r: any = { child, gone: undefined };
    r.exited = new Promise((res) =>
      child.on("exit", (code: number | null, signal: string | null) => {
        r.gone = signal ? `signal ${signal}` : `code ${code}`;
        res(code);
      }),
    );
    current = r;
    return r;
  };
  const first = run();
  const { child } = first;
  const state = () => readDriverState(full.state);
  const sent = (method: string): any[] => fakeRecord(record).filter((m) => m.method === method);
  const ask = (req: any): Promise<any> => driverRequest(full.socket, req, scaledWait(WAIT_MS));
  const logged = (): any[] =>
    existsSync(full.log)
      ? readFileSync(full.log, "utf8")
          .split("\n")
          .filter((l: string) => l.startsWith('{"risa"'))
          .map((l: string) => JSON.parse(l))
      : [];
  /** The last error the driver logged (its refusal names the socket), else "". */
  const lastError = () => logged().findLast((l) => l.error)?.error ?? "";
  /** Waits for the driver to run; one that exited first fails at once with its exit and last error. */
  const running = () =>
    wait(() => {
      if (current.gone)
        throw new Error(
          `codex driver on ${full.socket} exited (${current.gone}) before running: ${lastError()}`,
        );
      return state()?.status === "running";
    }, `codex driver on ${full.socket} running`);
  /** Run R's exit code, failing past a wait's bound naming the socket: a driver that never exits fails loudly. */
  const exit = (r: any = first) => {
    let timer: NodeJS.Timeout | undefined;
    const ms = scaledWait(WAIT_MS);
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`codex driver on ${full.socket}: no exit in ${ms} ms`)), ms);
    });
    return Promise.race([r.exited, late]).finally(() => clearTimeout(timer));
  };
  return { spec: full, dir, record, cue, exit, running, state, sent, ask, child, again: run, logged };
}

/** Polls COND until true, failing past a wait's bound naming WHAT; a COND that throws fails it at once. */
export const wait = (cond: () => unknown, what = "a condition") =>
  new Promise<void>((resolve, reject) => {
    const t0 = Date.now();
    const ms = scaledWait(WAIT_MS);
    const tick = () => {
      let met;
      try {
        met = cond();
      } catch (e) {
        return reject(e);
      }
      if (met) resolve();
      else if (Date.now() - t0 > ms) reject(new Error(`timed out after ${ms} ms waiting for ${what}`));
      else setTimeout(tick, 20);
    };
    tick();
  });

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const completed = (turnId: string, status = "completed") => ({
  method: "turn/completed",
  params: { threadId: "thread-fake-1", turn: { id: turnId, status } },
});

/** A stand-in companion: it keeps what it is told, after its own pid, in TOLD, and says each new line of SAY. */
export const STAND_IN = `
const fs = require("node:fs");
const [told, say, at] = process.argv.slice(1);
const keep = (l) => fs.appendFileSync(told, l + "\\n");
keep(JSON.stringify({ companion: process.pid }));
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  const lines = buf.split("\\n");
  buf = lines.pop();
  lines.forEach(keep);
});
process.stdin.on("end", () => process.exit(0));
setInterval(() => {
  const said = fs.existsSync(at) ? Number(fs.readFileSync(at, "utf8")) : 0;
  const lines = fs.existsSync(say) ? fs.readFileSync(say, "utf8").split("\\n").filter(Boolean) : [];
  if (lines.length === said) return;
  fs.writeFileSync(at, String(lines.length));
  for (const l of lines.slice(said)) fs.writeSync(1, l + "\\n");
}, 20);
`;

/** A driver with the stand-in companion: what it told (`told`, by kind), and `say` to have it say one line. */
export function withCompanion(cues: object[] = [], spec: Record<string, any> = {}) {
  const dir = testTempDir("cc-");
  const [told, said, at] = ["told", "say", "at"].map((f) => join(dir, f)) as [string, string, string];
  const d = start(cues, {
    companion: [process.execPath, "-e", STAND_IN, told, said, at],
    companionRestartMs: 20,
    ...spec,
  });
  const lines = () => fakeRecord(told);
  return {
    ...d,
    told: (kind: string): any[] => lines().filter((l) => l.tell === kind),
    pids: (): number[] => lines().flatMap((l) => (l.companion ? [l.companion] : [])),
    say: (s: object) => appendFileSync(said, `${JSON.stringify(s)}\n`),
  };
}
