#!/usr/bin/env node
// The stack slots for the shell (build's slots, build/slots.ts), LOOPS the checkout's .loops folder:
//
//   node slot-front.ts lease <loops> <n> <name>    slot N for NAME; 10: it is held
//   node slot-front.ts release <loops> <name>      every slot NAME holds
//   node slot-front.ts held <loops> <name>         0: NAME holds one; 10: it holds none
//
// 10 is the only "no": any other exit is a failure, which a script never reads as an answer.
import { leaseSlot, releaseSlot, slotOf } from "../build/door.ts";
import { isMain } from "../shared/is-main.mjs";

const NO = 10;

type Word = { args: number; run: (loops: string, ...args: string[]) => boolean };

const WORDS: Record<string, Word> = {
  lease: { args: 2, run: (loops, n, name) => leaseSlot(loops, n, name) },
  release: {
    args: 1,
    run(loops, name) {
      releaseSlot(loops, name);
      return true;
    },
  },
  held: { args: 1, run: (loops, name) => slotOf(loops, name) !== null },
};

function main([word = "", loops = "", ...args]: string[]) {
  const asked = Object.hasOwn(WORDS, word) ? WORDS[word] : undefined;
  if (!asked || !loops || args.length !== asked.args || args.includes("")) {
    console.error(`slot-front: ${word || "no word"}: lease <loops> <n> <name>, release|held <loops> <name>`);
    return process.exit(2);
  }
  if (!asked.run(loops, ...args)) process.exit(NO);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
