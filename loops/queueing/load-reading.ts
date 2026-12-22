// The load gate's reading as a process, for load-gate.sh's load_gate; the door never imports it.
//
//   node loops/queueing/load-reading.ts    one line: gateLine's (load-gate.ts)
import { isMain } from "../shared/is-main.mjs";
import { gateLine, readLoadGate } from "./load-gate.ts";

if (isMain(import.meta.url)) console.log(gateLine(readLoadGate()));
