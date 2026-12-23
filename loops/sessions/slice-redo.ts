// node slice-redo.ts model <main> <topic> <n>: prints slice N's rerun model, or nothing. commands/new.sh and
// commands/review-facts.ts run it by this path; the log is build's (build/redo-log.ts).
import { redoModel } from "../build/redo-log.ts";
import { isMain } from "../shared/is-main.mjs";

if (isMain(import.meta.url)) {
  const [cmd, main, topic, n] = process.argv.slice(2);
  if (cmd !== "model" || !main || !topic || !n) {
    console.error("usage: slice-redo.ts model <main> <topic> <n>");
    process.exitCode = 1;
  } else {
    const model = redoModel(main, topic, n);
    if (model) console.log(model);
  }
}
