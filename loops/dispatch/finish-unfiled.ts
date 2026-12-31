// The report of a finish (finish-act.ts), and those that couldn't be filed (RISA-5675). An act's topic is gone by
// then, or isn't tried again at that tip, so nothing would make its report anew. Each is kept in a file of its own
// under .loops/, never in the dispatcher's state, where another process's write could drop it; a step of the tick
// files the one left alone longest, so one that never files holds up no other. `risa finish` by hand keeps its own
// there too.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asksDirOf } from "../attention/door.ts";
import { run } from "./run.ts";
import type { Step } from "./step.ts";

const ASK = join(dirname(fileURLToPath(import.meta.url)), "..", "commands", "ask-front.ts");
/** One that couldn't be filed is left alone this long. */
const AGAIN_MS = 10 * 60_000;

/** One report of a finish: its topic and its whole text. */
type FinishReport = { topic: string; text: string };

/** Files REPORT in the asks; the same one standing there already is no second one. */
export function fileReport(
  { topic, text }: FinishReport,
  { main, env, asks = asksDirOf(main, env) }: { main: string; env: NodeJS.ProcessEnv; asks?: string },
) {
  const args = [ASK, "ask", "--topic", topic, "--session", "finish", "--report", text];
  // Tried again after a limit that ended it once it was filed, it is no second one: a kept topic's and a failed act's
  // name their tip, so another tip's is (RISA-5585).
  return run(process.execPath, [...args, "--unless-same"], {
    cwd: main,
    env: { ...env, RISA_ASKS_DIR: asks },
  });
}

const folderOf = (loops: string) => join(loops, ".finish-unfiled");

/** Keeps REPORT under LOOPS for a later tick to file; the same one twice is one file. */
export function keepUnfiled(loops: string, report: FinishReport) {
  const folder = folderOf(loops);
  const text = JSON.stringify(report);
  const file = join(folder, `${createHash("sha256").update(text).digest("hex").slice(0, 16)}.json`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${file}.${process.pid}.tmp`, text);
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** The files kept under LOOPS that are due at NOW, the one left alone longest first. */
function dueUnfiled(loops: string, now: number): string[] {
  let names: string[];
  try {
    names = readdirSync(folderOf(loops));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => join(folderOf(loops), n))
    .map((file) => ({ file, at: statSync(file).mtimeMs }))
    .filter(({ at }) => now - at >= AGAIN_MS)
    .sort((a, b) => a.at - b.at)
    .map(({ file }) => file);
}

/** Files one report an earlier finish couldn't; one that fails again waits its turn behind the others. */
export const unfiledStep: Step<object, void> = {
  name: "finish",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step({ p, env, mode }, _, say) {
    const [file] = dueUnfiled(p.loops, Date.now());
    if (!file) return;
    if (mode.dryRun) return say(`finish: would file a report kept in ${file}`);
    // First, so that whatever fails below, reading it included, it goes behind the others.
    utimesSync(file, new Date(), new Date());
    const report = JSON.parse(readFileSync(file, "utf8")) as FinishReport;
    const r = fileReport(report, { main: p.main, env, asks: p.asks });
    if (!r.ok) return say(`finish: ${report.topic}'s report still can't be filed, kept in ${file}: ${r.err}`);
    rmSync(file, { force: true });
    say(`finish: filed ${report.topic}'s report, kept since it couldn't be`);
  },
};
