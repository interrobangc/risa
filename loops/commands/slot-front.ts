#!/usr/bin/env node
// The stack slots for the shell (build's slots, build/slots.ts), LOOPS the checkout's .loops folder:
//
//   node slot-front.ts lease <loops> <n> <name>    slot N for NAME; 10: it is held
//   node slot-front.ts release <loops> <name>      every slot NAME holds
//   node slot-front.ts held <loops> <name>         0: NAME holds one; 10: it holds none
//   node slot-front.ts free <loops> <name> <prd command> [<n>]
//                                                  slot N, or the lowest free one, leased for NAME in this
//                                                  one call (build's freeSlot: a leased slot is taken, and
//                                                  one the stackStatus hook doesn't say is free), `slot=<n>`
//                                                  on fd 3; 10: none is, said on stderr
//
// 10 is the only "no": any other exit is a failure, which a script never reads as an answer.
import { writeSync } from "node:fs";
import { leaseSlot, releaseSlot, slotOf } from "../build/door.ts";
import { isMain } from "../shared/is-main.mjs";

const NO = 10;

type Word = {
  /** how many arguments after LOOPS, at least and at most */
  args: [number, number];
  run: (loops: string, ...args: string[]) => boolean | Promise<boolean>;
};

/** `free`: the slot leased and told, or the refusal said. */
async function free(loops: string, name: string, prdCmd: string, want = ""): Promise<boolean> {
  const { loadConfig } = await import("../config/config.ts");
  const { leaseFree } = await import("./stack-read.ts");
  const hook = loadConfig().config.hooks?.stackStatus;
  const hooked = typeof hook === "string";
  const found = leaseFree({ loops, name, want, prdCmd, hooked }, process.env);
  if ("refuse" in found) {
    console.error(found.refuse);
    return false;
  }
  // A lease nobody was told of goes back: the script that asked never learns it has one.
  try {
    writeSync(3, `slot=${found.slot}\n`);
  } catch (e) {
    releaseSlot(loops, name);
    throw e;
  }
  return true;
}

const WORDS: Record<string, Word> = {
  lease: { args: [2, 2], run: (loops, n, name) => leaseSlot(loops, n, name) },
  release: {
    args: [1, 1],
    run(loops, name) {
      releaseSlot(loops, name);
      return true;
    },
  },
  held: { args: [1, 1], run: (loops, name) => slotOf(loops, name) !== null },
  free: { args: [2, 3], run: free },
};

async function main([word = "", loops = "", ...args]: string[]) {
  const asked = Object.hasOwn(WORDS, word) ? WORDS[word] : undefined;
  if (!asked || !loops || args.length < asked.args[0] || args.length > asked.args[1] || args.includes("")) {
    console.error(
      `slot-front: ${word || "no word"}: lease <loops> <n> <name>, release|held <loops> <name>, free <loops> <name> <prd command> [<n>]`,
    );
    return process.exit(2);
  }
  if (!(await asked.run(loops, ...args))) process.exit(NO);
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
